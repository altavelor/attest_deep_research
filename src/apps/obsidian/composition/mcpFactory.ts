import { McpConnectionPool, mcpLaunchConfirmed } from "@adapters/mcp";
import type { McpClientPort, McpLaunchTrustPort } from "@application/ports";
import {
  createMcpTurnToolset,
  McpApprovalBroker,
  McpCatalogService,
} from "@application/use-cases/mcp";
import type { McpTurnToolset } from "@application/ports";
import type { SavedChatSettings } from "@core/chat/savedChat";
import { resolveChatMcpServers, type McpLaunchCheck, type McpServerProfile } from "@core/mcp";
import { loadDesktopProcessApi } from "../desktopProcess";
import { ObsidianMcpLaunchTrust } from "../mcpLaunchTrust";
import { obsidianRequestFetch } from "../obsidianFetch";
import { PLUGIN_VERSION } from "../pluginMetadata";
import type { CompositionContext } from "./CompositionContext";
import { McpChangeNotifier } from "./mcpStoredCheck";

export interface McpRuntime {
  client: McpClientPort;
  catalog: McpCatalogService;
  changes: McpChangeNotifier;
  approvals: McpApprovalBroker;
  launchTrust: McpLaunchTrustPort;
  launchAllowed: McpLaunchCheck;
}

/** Builds the MCP client, the catalog check service, the call approval broker and the device launch trust; nothing connects until a check runs. */
export function createMcpRuntime(
  ctx: Pick<CompositionContext, "isMobile" | "logger" | "app">,
): McpRuntime {
  const launchTrust = new ObsidianMcpLaunchTrust(ctx.app);
  let launcher: ReturnType<typeof loadDesktopProcessApi>;
  let launcherLoaded = false;
  const client = new McpConnectionPool({
    fetch: obsidianRequestFetch,
    desktop: !ctx.isMobile,
    clientInfo: { name: "attest", version: PLUGIN_VERSION },
    log: ctx.logger,
    get processLauncher() {
      if (ctx.isMobile) return undefined;
      if (!launcherLoaded) {
        launcher = loadDesktopProcessApi();
        launcherLoaded = true;
      }
      return launcher;
    },
    launchTrust,
  });
  const catalog = new McpCatalogService(client, {
    onCheckFailed: (_profile, outcome) =>
      ctx.logger.logError(new Error(`${outcome.error.code}: ${outcome.error.message}`), {
        url: "mcp:check",
      }),
  });
  return {
    client,
    catalog,
    changes: new McpChangeNotifier(),
    approvals: new McpApprovalBroker(),
    launchTrust,
    launchAllowed: (profile) => mcpLaunchConfirmed(launchTrust, profile),
  };
}

/**
 * Returns the chat-session hook that builds a turn's MCP tools from the chat's
 * server set. Calls re-read the stored profiles, and a turn without enabled
 * servers gets no toolset at all.
 */
export function mcpTurnToolsetFactory(
  runtime: Pick<McpRuntime, "client" | "approvals"> & Partial<Pick<McpRuntime, "launchAllowed">>,
  readProfiles: () => readonly McpServerProfile[],
  desktop: boolean,
): (input: { chatSessionId: string; settings: SavedChatSettings }) => McpTurnToolset | undefined {
  return ({ chatSessionId, settings }) => {
    const servers = resolveChatMcpServers(readProfiles(), settings.mcpServerOverrides);
    if (!servers.some((server) => server.enabled)) return undefined;
    return createMcpTurnToolset({
      servers,
      desktop,
      chatSessionId,
      client: runtime.client,
      approval: runtime.approvals,
      ...(runtime.launchAllowed ? { launchAllowed: runtime.launchAllowed } : {}),
      current: (serverId) =>
        resolveChatMcpServers(readProfiles(), settings.mcpServerOverrides).find(
          (server) => server.profile.id === serverId,
        ),
    });
  };
}
