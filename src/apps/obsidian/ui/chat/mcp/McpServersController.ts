import {
  buildMcpOffer,
  mcpTransportAvailable,
  MCP_MAX_OFFERED_TOOLS,
  type ChatMcpServer,
  type McpLaunchCheck,
} from "@core/mcp";
import type { McpCatalogService } from "@application/use-cases/mcp";
import type { Translate } from "@adapters/i18n";
import { renderMcpMasterRow } from "./mcpMasterRow";
import { renderMcpServerRow } from "./mcpServerRow";

const MASTER_ROW_MIN_SERVERS = 2;

export interface McpServersControllerOptions {
  t: Translate;
  desktop: boolean;
  launchAllowed?: McpLaunchCheck;
  checks: Pick<McpCatalogService, "subscribe" | "isChecking">;
  getServers(): ChatMcpServer[];
  isRunning(): boolean;
  getToollessModelName(): string | null;
  setServerEnabled(serverId: string, enabled: boolean): Promise<void>;
  setServersEnabled(enabled: boolean): Promise<void>;
  checkServer(serverId: string): Promise<void>;
  resetServers(): Promise<void>;
  openSettings(): void;
  requestClose(): void;
  onServersChanged(): void;
}

/**
 * Owns the content of the chat MCP window and its subscription to catalog checks. Every
 * action reads the servers anew by id, and a generation counter keeps answers that arrive
 * after disposal from drawing into a closed window; the composer button still follows them.
 * The controller also holds which rows are open, because every redraw rebuilds the DOM.
 */
export class McpServersController {
  private rootEl: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private generation = 0;
  private readonly expanded = new Set<string>();

  constructor(private readonly options: McpServersControllerOptions) {}

  mount(containerEl: HTMLElement): void {
    this.rootEl = containerEl.createDiv({ cls: "attest-mcp-chat" });
    this.unsubscribe = this.options.checks.subscribe(() => this.render());
    this.render();
  }

  render(): void {
    const rootEl = this.rootEl;
    if (!rootEl) return;
    const { t } = this.options;
    const servers = this.options.getServers();
    rootEl.empty();
    rootEl.createDiv({ cls: "attest-mcp-chat__desc", text: t("mcp.chatModal.desc") });
    if (this.options.isRunning()) {
      rootEl.createDiv({ cls: "attest-mcp-chat__notice", text: t("mcp.chatModal.running") });
    }
    const toollessModel = this.options.getToollessModelName();
    if (toollessModel !== null) {
      rootEl.createDiv({
        cls: "attest-mcp-chat__notice attest-mcp-chat__notice--warning",
        text: t("mcp.chatModal.toolless", { model: toollessModel }),
      });
    }
    const offer = buildMcpOffer(servers, {
      desktop: this.options.desktop,
      ...(this.options.launchAllowed ? { launchAllowed: this.options.launchAllowed } : {}),
    });
    if (offer.omitted > 0) {
      rootEl.createDiv({
        cls: "attest-mcp-chat__notice attest-mcp-chat__notice--warning",
        text: t("mcp.limitWarning", {
          count: offer.tools.length + offer.omitted,
          limit: MCP_MAX_OFFERED_TOOLS,
        }),
      });
    }
    const listEl = rootEl.createDiv({ cls: "attest-mcp-chat__list" });
    if (servers.length >= MASTER_ROW_MIN_SERVERS) {
      renderMcpMasterRow(listEl, servers, {
        t,
        desktop: this.options.desktop,
        onToggleAll: (enabled) => this.toggleAll(enabled),
        onReset: () => this.afterChange(this.options.resetServers()),
      });
    }
    for (const [index, server] of servers.entries()) {
      const serverId = server.profile.id;
      renderMcpServerRow(listEl, server, index + 1, {
        t,
        desktop: this.options.desktop,
        ...(this.options.launchAllowed ? { launchAllowed: this.options.launchAllowed } : {}),
        checking: this.options.checks.isChecking(serverId),
        modelToolless: toollessModel !== null,
        expanded: this.expanded,
        onToggle: (enabled) => this.toggle(serverId, enabled),
        onRefresh: () => this.check(serverId),
      });
    }
    this.renderFooter(rootEl);
  }

  dispose(): void {
    this.generation += 1;
    this.expanded.clear();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.rootEl?.empty();
    this.rootEl?.remove();
  }

  private renderFooter(rootEl: HTMLElement): void {
    const { t } = this.options;
    const footerEl = rootEl.createDiv({ cls: "attest-mcp-chat__footer" });
    const settingsEl = footerEl.createEl("a", {
      cls: "attest-mcp-chat__settings-link",
      text: t("mcp.chatModal.openSettings"),
      href: "#",
    });
    settingsEl.addEventListener("click", (event) => {
      event.preventDefault();
      this.options.requestClose();
      this.options.openSettings();
    });
  }

  private toggle(serverId: string, enabled: boolean): void {
    this.afterChange(this.options.setServerEnabled(serverId, enabled));
    if (enabled) this.checkIfNeeded(serverId);
  }

  private toggleAll(enabled: boolean): void {
    const switchedOn = enabled
      ? this.options
          .getServers()
          .filter(
            (server) =>
              !server.enabled &&
              mcpTransportAvailable(server.profile.transport.kind, this.options.desktop),
          )
          .map((server) => server.profile.id)
      : [];
    this.afterChange(this.options.setServersEnabled(enabled));
    for (const serverId of switchedOn) this.checkIfNeeded(serverId);
  }

  private checkIfNeeded(serverId: string): void {
    const server = this.options.getServers().find((candidate) => candidate.profile.id === serverId);
    const confirmed =
      server?.profile.transport.kind !== "stdio" ||
      this.options.launchAllowed?.(server.profile) !== false;
    if (confirmed && server?.enabled && (!server.profile.catalog || server.profile.catalogStale)) {
      this.check(serverId);
    }
  }

  private check(serverId: string): void {
    this.afterChange(this.options.checkServer(serverId));
    this.render();
  }

  private afterChange(pending: Promise<void>): void {
    const generation = this.generation;
    this.options.onServersChanged();
    this.render();
    void pending
      .catch(() => undefined)
      .then(() => {
        this.options.onServersChanged();
        if (generation === this.generation) this.render();
      });
  }
}
