import {
  isMcpError,
  MCP_CALL_TIMEOUT_MS,
  MCP_CONNECT_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
  McpError,
  mcpNotification,
  mcpRequest,
  mcpResultFor,
  mcpSecretValues,
  mcpTransportFingerprint,
  parseMcpInitialize,
  redactMcpError,
  type McpServerProfile,
} from "@core/mcp";
import { withMcpDeadline } from "./deadline";
import type { McpTransportSession } from "./types";

export type McpSessionFactory = (profile: McpServerProfile) => McpTransportSession | undefined;

interface SessionEntry {
  key: string;
  session: McpTransportSession;
  ready: Promise<void>;
  nextId: number;
}

/**
 * Keeps one initialized MCP session per profile for tool calls. Concurrent
 * first calls share one `initialize`; a changed transport replaces the session,
 * an expired session is reopened once, and a cancelled call notifies the server.
 */
export class McpToolSessions {
  private readonly entries = new Map<string, SessionEntry>();
  private readonly lifetime = new AbortController();

  constructor(
    private readonly create: McpSessionFactory,
    private readonly clientInfo: { name: string; version: string },
  ) {}

  async call(
    profile: McpServerProfile,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (this.lifetime.signal.aborted)
      throw new McpError("mcp-unreachable", "The client was closed.");
    try {
      return await withMcpDeadline(signal, MCP_CALL_TIMEOUT_MS, async (inner) => {
        const used = this.entry(profile);
        try {
          return await this.request(used, method, params, inner);
        } catch (error) {
          if (!expired(error)) throw error;
          this.drop(profile.id, used);
        }
        const fresh = this.entry(profile);
        try {
          return await this.request(fresh, method, params, inner);
        } catch (error) {
          if (expired(error)) this.drop(profile.id, fresh);
          throw error;
        }
      });
    } catch (error) {
      if (expired(error)) {
        throw new McpError("mcp-unreachable", "The session expired.");
      }
      throw isMcpError(error) ? redactMcpError(error, mcpSecretValues(profile)) : error;
    }
  }

  async release(profileId: string): Promise<void> {
    const entry = this.entries.get(profileId);
    if (!entry) return;
    this.entries.delete(profileId);
    await closeQuietly(entry.session);
  }

  async dispose(): Promise<void> {
    this.lifetime.abort(new McpError("mcp-unreachable", "The client was closed."));
    const sessions = [...this.entries.values()].map((entry) => entry.session);
    this.entries.clear();
    await Promise.all(sessions.map(closeQuietly));
  }

  private async request(
    entry: SessionEntry,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    await withMcpDeadline(signal, MCP_CALL_TIMEOUT_MS, () => entry.ready);
    const id = entry.nextId++;
    const cancel = () => {
      void entry.session
        .notify(mcpNotification("notifications/cancelled", { requestId: id, reason: "cancelled" }))
        .catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return mcpResultFor(await entry.session.send(mcpRequest(id, method, params), signal), id);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  private entry(profile: McpServerProfile): SessionEntry {
    const key = sessionKey(profile);
    const existing = this.entries.get(profile.id);
    if (existing?.key === key) return existing;
    if (existing) this.drop(profile.id, existing);
    const session = this.create(profile);
    if (!session) throw new McpError("mcp-platform-unsupported");
    const entry: SessionEntry = { key, session, ready: Promise.resolve(), nextId: 2 };
    entry.ready = this.initialize(session).catch((error: unknown) => {
      this.drop(profile.id, entry);
      throw error;
    });
    entry.ready.catch(() => undefined);
    this.entries.set(profile.id, entry);
    return entry;
  }

  private async initialize(session: McpTransportSession): Promise<void> {
    await withMcpDeadline(this.lifetime.signal, MCP_CONNECT_TIMEOUT_MS, async (signal) => {
      parseMcpInitialize(
        mcpResultFor(
          await session.send(
            mcpRequest(1, "initialize", {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {},
              clientInfo: this.clientInfo,
            }),
            signal,
          ),
          1,
        ),
      );
      await session.notify(mcpNotification("notifications/initialized"), signal);
    });
  }

  private drop(profileId: string, entry: SessionEntry): void {
    if (this.entries.get(profileId) !== entry) return;
    this.entries.delete(profileId);
    void closeQuietly(entry.session);
  }
}

function sessionKey(profile: McpServerProfile): string {
  const values =
    profile.transport.kind === "streamable-http"
      ? profile.transport.headers
      : profile.transport.env;
  return JSON.stringify([
    profile.id,
    mcpTransportFingerprint(profile.transport),
    values.map((entry) => [entry.name, entry.value]),
  ]);
}

function expired(error: unknown): boolean {
  return isMcpError(error) && error.details?.sessionExpired === true;
}

async function closeQuietly(session: McpTransportSession): Promise<void> {
  try {
    await session.close();
  } catch {
    return;
  }
}
