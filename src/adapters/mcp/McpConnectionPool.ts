import {
  isMcpError,
  MCP_CATALOG_ITEMS_LIMIT,
  MCP_CATALOG_PAGE_LIMIT,
  MCP_CONNECT_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
  McpError,
  mcpNotification,
  mcpRequest,
  mcpResultFor,
  mcpSecretValues,
  mcpEndpointLabel,
  mcpTransportAvailable,
  parseMcpInitialize,
  parseMcpPromptsPage,
  parseMcpResourcesPage,
  parseMcpToolsPage,
  redactMcpError,
  type McpCatalogSnapshot,
  type McpPage,
  type McpServerProfile,
  type McpTransport,
} from "@core/mcp";
import type { McpClientPort, McpLaunchTrustPort, McpProcessLauncher } from "@application/ports";
import { withMcpDeadline } from "./deadline";
import { McpToolSessions } from "./McpToolSessions";
import { mcpLaunchConfirmed } from "./launchTrust";
import { StdioTransport, type McpRestartGate } from "./StdioTransport";
import { StreamableHttpTransport } from "./StreamableHttpTransport";
import type { McpRequestLog, McpTransportSession } from "./types";

export interface McpConnectionPoolOptions {
  fetch: typeof fetch;
  desktop: boolean;
  clientInfo: { name: string; version: string };
  now?: () => Date;
  log?: McpRequestLog;
  processLauncher?: McpProcessLauncher;
  launchTrust?: McpLaunchTrustPort;
}

type SessionStrategy = (
  profile: McpServerProfile,
  options: McpConnectionPoolOptions,
  restart?: McpRestartGate,
) => McpTransportSession | undefined;

const SESSION_STRATEGIES: Partial<Record<McpTransport["kind"], SessionStrategy>> = {
  "streamable-http": (profile, options) =>
    new StreamableHttpTransport({
      transport: profile.transport as Extract<McpTransport, { kind: "streamable-http" }>,
      fetch: options.fetch,
      secrets: mcpSecretValues(profile),
    }),
  stdio: (profile, options, restart) => {
    if (!options.processLauncher) return undefined;
    if (!mcpLaunchConfirmed(options.launchTrust, profile)) {
      throw new McpError("mcp-launch-not-confirmed");
    }
    return new StdioTransport({
      transport: profile.transport as Extract<McpTransport, { kind: "stdio" }>,
      launcher: options.processLauncher,
      secrets: mcpSecretValues(profile),
      ...(restart ? { restart } : {}),
      ...(options.log ? { log: options.log } : {}),
      ...(options.now ? { now: () => options.now!().getTime() } : {}),
    });
  },
};

/**
 * Opens MCP sessions through the transport strategy of each profile. A catalog
 * inspection uses a session of its own and closes it before returning, while
 * tool, prompt and resource calls share one long-lived session per profile until it is released.
 */
export class McpConnectionPool implements McpClientPort {
  private readonly inspections = new Map<AbortController, McpTransportSession>();
  private readonly restarts = new Map<string, McpRestartGate>();
  private readonly sessions: McpToolSessions;

  constructor(private readonly options: McpConnectionPoolOptions) {
    this.sessions = new McpToolSessions(
      (profile) => this.strategyFor(profile)?.(profile, this.options, this.restartGate(profile.id)),
      options.clientInfo,
    );
  }

  callTool(
    profile: McpServerProfile,
    toolName: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.logged(profile, "tools/call", () =>
      this.sessions.call(profile, "tools/call", { name: toolName, arguments: args }, signal),
    );
  }

  getPrompt(
    profile: McpServerProfile,
    name: string,
    args: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.logged(profile, "prompts/get", () =>
      this.sessions.call(profile, "prompts/get", { name, arguments: args }, signal),
    );
  }

  readResource(
    profile: McpServerProfile,
    uri: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.logged(profile, "resources/read", () =>
      this.sessions.call(profile, "resources/read", { uri }, signal),
    );
  }

  release(profileId: string): Promise<void> {
    this.restarts.delete(profileId);
    return this.sessions.release(profileId);
  }

  async inspect(profile: McpServerProfile, signal: AbortSignal): Promise<McpCatalogSnapshot> {
    const session = this.strategyFor(profile)?.(
      profile,
      this.options,
      this.restartGate(profile.id),
    );
    if (!session) throw new McpError("mcp-platform-unsupported");
    const controller = new AbortController();
    const follow = () => controller.abort(signal.reason);
    if (signal.aborted) follow();
    signal.addEventListener("abort", follow, { once: true });
    this.inspections.set(controller, session);
    try {
      return await withMcpDeadline(controller.signal, MCP_CONNECT_TIMEOUT_MS, (inner) =>
        this.readCatalog(session, inner),
      );
    } catch (error) {
      throw isMcpError(error) ? redactMcpError(error, mcpSecretValues(profile)) : error;
    } finally {
      signal.removeEventListener("abort", follow);
      this.inspections.delete(controller);
      await session.close();
    }
  }

  async dispose(): Promise<void> {
    const inspections = [...this.inspections];
    this.inspections.clear();
    for (const [controller, session] of inspections) {
      controller.abort(disposed());
      void session.close().catch(() => undefined);
    }
    await this.sessions.dispose();
  }

  /**
   * Writes the method, duration and outcome of one server request to the debug log. The URL is
   * reduced to its origin and neither the request nor the response body is written.
   */
  private async logged(
    profile: McpServerProfile,
    method: string,
    run: () => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const log = this.options.log;
    if (!log) return run();
    const clock = this.options.now ?? (() => new Date());
    const started = clock().getTime();
    const entry = (status: number, statusText: string) => ({
      url: mcpEndpointLabel(profile.transport, mcpSecretValues(profile)),
      method: `mcp ${method}`,
      status,
      statusText,
      durationMs: Math.max(0, clock().getTime() - started),
    });
    try {
      const result = await run();
      log.logResponse(entry(200, "ok"));
      return result;
    } catch (error) {
      log.logResponse(entry(0, isMcpError(error) ? error.code : "failed"));
      throw error;
    }
  }

  private restartGate(profileId: string): McpRestartGate {
    const existing = this.restarts.get(profileId);
    if (existing) return existing;
    const gate: McpRestartGate = { blockedUntil: 0 };
    this.restarts.set(profileId, gate);
    return gate;
  }

  private strategyFor(profile: McpServerProfile): SessionStrategy | undefined {
    return mcpTransportAvailable(profile.transport.kind, this.options.desktop)
      ? SESSION_STRATEGIES[profile.transport.kind]
      : undefined;
  }

  private async readCatalog(
    session: McpTransportSession,
    signal: AbortSignal,
  ): Promise<McpCatalogSnapshot> {
    let nextId = 1;
    const call = async (method: string, params?: Record<string, unknown>) => {
      const id = nextId++;
      return mcpResultFor(await session.send(mcpRequest(id, method, params), signal), id);
    };
    const init = parseMcpInitialize(
      await call("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: this.options.clientInfo,
      }),
    );
    await session.notify(mcpNotification("notifications/initialized"), signal);
    let truncated = false;
    const list = async <T>(
      supported: boolean,
      method: string,
      parse: (result: Record<string, unknown>) => McpPage<T>,
    ): Promise<T[]> => {
      if (!supported) return [];
      const items: T[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MCP_CATALOG_PAGE_LIMIT; page += 1) {
        const parsed = parse(await call(method, cursor === undefined ? undefined : { cursor }));
        items.push(...parsed.items);
        cursor = parsed.nextCursor;
        if (parsed.cursorDropped) truncated = true;
        if (items.length > MCP_CATALOG_ITEMS_LIMIT) {
          truncated = true;
          return items.slice(0, MCP_CATALOG_ITEMS_LIMIT);
        }
        if (cursor === undefined) return items;
      }
      truncated = true;
      return items;
    };
    const tools = await list(init.supports.tools, "tools/list", parseMcpToolsPage);
    const prompts = await list(init.supports.prompts, "prompts/list", parseMcpPromptsPage);
    const resources = await list(init.supports.resources, "resources/list", parseMcpResourcesPage);
    return {
      ...init,
      tools,
      prompts,
      resources,
      truncated,
      checkedAt: (this.options.now?.() ?? new Date()).toISOString(),
    };
  }
}

function disposed(): Error {
  const reason = new Error("The MCP client was disposed.");
  reason.name = "AbortError";
  return reason;
}
