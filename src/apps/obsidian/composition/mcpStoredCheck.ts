import { applyMcpCheck, mcpCatalogItemsChanged, type McpServerProfile } from "@core/mcp";
import type { McpCatalogService } from "@application/use-cases/mcp";

export type McpCheckWatch = Pick<McpCatalogService, "subscribe" | "isChecking">;

/** Tells subscribers that a stored MCP profile changed outside the settings tab. */
export class McpChangeNotifier {
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

/** Combines the running-check state of the catalog service with stored-profile changes for chat views. */
export function chatMcpChecks(catalog: McpCheckWatch, changes: McpChangeNotifier): McpCheckWatch {
  return {
    isChecking: (profileId) => catalog.isChecking(profileId),
    subscribe: (listener) => {
      const fromCatalog = catalog.subscribe(listener);
      const fromChanges = changes.subscribe(listener);
      return () => {
        fromCatalog();
        fromChanges();
      };
    },
  };
}

/**
 * Checks one stored server and saves only its fresh catalog or check error. The
 * outcome is applied to the profile stored under the same id once the check ends,
 * and dropped when that profile is gone or now reaches another transport. A fresh
 * catalog that changed a known item drops the server's remembered chat permissions.
 */
export async function checkStoredMcpServer(
  ctx: {
    getSettings(): { mcpServers: McpServerProfile[] };
    saveSettings(): Promise<void>;
  },
  catalog: Pick<McpCatalogService, "check">,
  changes: McpChangeNotifier,
  serverId: string,
  approvals: { forgetServer(serverId: string): void },
): Promise<void> {
  const profile = ctx.getSettings().mcpServers.find((candidate) => candidate.id === serverId);
  if (!profile) return;
  const checkedTransport = JSON.stringify(profile.transport);
  const outcome = await catalog.check(profile);
  const settings = ctx.getSettings();
  const current = settings.mcpServers.find((candidate) => candidate.id === serverId);
  if (!current || JSON.stringify(current.transport) !== checkedTransport) return;
  if (outcome.ok && mcpCatalogItemsChanged(current.catalog, outcome.catalog)) {
    approvals.forgetServer(serverId);
  }
  settings.mcpServers = settings.mcpServers.map((candidate) =>
    candidate.id === serverId ? applyMcpCheck(current, outcome) : candidate,
  );
  changes.notify();
  await ctx.saveSettings();
}
