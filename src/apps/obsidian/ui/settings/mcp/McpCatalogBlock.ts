import {
  isMcpItemAllowed,
  MCP_ITEM_KINDS,
  mcpCatalogKeys,
  mcpCheckFailure,
  mcpItemKey,
  mcpTransportFingerprint,
  readMcpCatalogSnapshot,
  McpError,
  setAllMcpItemsAllowed,
  setMcpItemAllowed,
  type McpCatalogSnapshot,
  type McpCheckError,
  type McpItemKind,
  type McpModelAccess,
  type McpServerProfile,
  mcpServiceToolName,
} from "@core/mcp";
import type { McpClientPort } from "@application/ports";
import type { MessageKey, Translate } from "@adapters/i18n";
import { applyMcpWindowCatalog, type McpWindowCatalogState } from "./mcpCatalogSave";
import { renderMcpCatalogRow, type McpCatalogItem } from "./mcpCatalogRows";
import {
  mcpTabForKey,
  renderMcpCatalogHeader,
  renderMcpCheckError,
  renderMcpDesktopSummary,
  untilAborted,
} from "./mcpCatalogHeader";

export interface McpCatalogBlockOptions {
  t: Translate;
  profile?: McpServerProfile;
  profiles?: readonly McpServerProfile[];
  readOnly: boolean;
  client?: Pick<McpClientPort, "inspect">;
  now: () => Date;
  buildDraft(): McpServerProfile;
  getStoredProfile?: () => McpServerProfile | undefined;
}

const PAGE_SIZE = 50;
const TAB_KEYS: Record<McpItemKind, MessageKey> = {
  tool: "mcp.catalog.tab.tool",
  prompt: "mcp.catalog.tab.prompt",
  resource: "mcp.catalog.tab.resource",
};
const EMPTY_KEYS: Record<McpItemKind, MessageKey> = {
  tool: "mcp.catalog.empty.tool",
  prompt: "mcp.catalog.empty.prompt",
  resource: "mcp.catalog.empty.resource",
};
const SUPPORT_FIELDS = { tool: "tools", prompt: "prompts", resource: "resources" } as const;

/**
 * Shows the server catalog inside the server window and keeps the unsaved
 * check result and model access of the draft. A check runs against the current
 * form values, and its result is dropped when the window closes or the
 * connection fields change before it answers.
 */
export class McpCatalogBlock {
  private catalog?: McpCatalogSnapshot;
  private lastCheckError?: McpCheckError;
  private access: McpModelAccess;
  private windowCheck?: McpWindowCatalogState["windowCheck"];
  private accessTouched = false;
  private staleEl?: HTMLElement;
  private controller?: AbortController;
  private disposed = false;
  private activeKind: McpItemKind = "tool";
  private hostEl?: HTMLElement;
  private tabButtons = new Map<McpItemKind, HTMLElement>();

  constructor(private readonly options: McpCatalogBlockOptions) {
    const profile = options.profile;
    this.catalog = profile?.catalog;
    this.lastCheckError = profile?.lastCheckError;
    this.access = structuredClone(profile?.modelAccess) ?? {
      deniedTools: [],
      deniedPrompts: [],
      deniedResources: [],
    };
  }

  render(hostEl: HTMLElement): void {
    this.hostEl = hostEl;
    this.redraw();
  }

  dispose(): void {
    this.disposed = true;
    this.controller?.abort();
    this.controller = undefined;
    this.hostEl = undefined;
  }

  /** Writes the window's check result and model access onto a profile built from the form. */
  applyTo(built: McpServerProfile): McpServerProfile {
    return applyMcpWindowCatalog(
      built,
      {
        access: this.access,
        accessTouched: this.accessTouched,
        displayedCatalog: this.options.profile?.catalog,
        windowCheck: this.windowCheck,
      },
      this.options.getStoredProfile?.() ?? this.options.profile,
    );
  }

  /** Updates the outdated mark after the connection fields change. */
  refreshStale(): void {
    this.staleEl?.toggleClass("is-hidden", !this.isStale());
  }

  private redraw(): void {
    const hostEl = this.hostEl;
    if (!hostEl) return;
    const { t } = this.options;
    hostEl.empty();
    this.staleEl = undefined;
    hostEl.addClass("attest-mcp-catalog");
    hostEl.createEl("h3", { cls: "attest-mcp-catalog__heading", text: t("mcp.catalog.heading") });
    if (this.options.readOnly) {
      renderMcpDesktopSummary(hostEl, t, this.catalog);
      return;
    }
    this.staleEl = renderMcpCatalogHeader(hostEl, {
      t,
      catalog: this.catalog,
      checking: Boolean(this.controller),
      now: this.options.now(),
      onCheck: () => void this.check(),
    });
    this.refreshStale();
    if (this.lastCheckError && !this.controller) {
      renderMcpCheckError(hostEl, t, this.lastCheckError, () => void this.check());
    }
    if (!this.catalog) {
      hostEl.createDiv({ cls: "attest-mcp-catalog__hint", text: t("mcp.catalog.unchecked") });
      return;
    }
    this.renderTabs(hostEl, this.catalog);
  }

  private renderTabs(hostEl: HTMLElement, catalog: McpCatalogSnapshot): void {
    const tablist = hostEl.createDiv({
      cls: "attest-mcp-catalog__tabs",
      attr: { role: "tablist" },
    });
    const panel = hostEl.createDiv({
      cls: "attest-mcp-catalog__panel",
      attr: { role: "tabpanel" },
    });
    this.tabButtons.clear();
    for (const kind of MCP_ITEM_KINDS) {
      const tab = tablist.createEl("button", {
        cls: "attest-mcp-catalog__tab",
        attr: { type: "button", role: "tab", "data-kind": kind },
      });
      this.tabButtons.set(kind, tab);
      tab.addEventListener("click", () => this.selectTab(kind));
    }
    tablist.addEventListener("keydown", (event) => {
      const next = mcpTabForKey(event.key, this.activeKind);
      if (!next) return;
      event.preventDefault();
      this.selectTab(next);
      this.tabButtons.get(next)?.focus();
    });
    this.updateTabLabels();
    this.renderPanel(panel, catalog);
  }

  private selectTab(kind: McpItemKind): void {
    if (kind === this.activeKind) return;
    this.activeKind = kind;
    this.redraw();
  }

  private updateTabLabels(): void {
    const { t } = this.options;
    const catalog = this.catalog;
    if (!catalog) return;
    for (const [kind, tab] of this.tabButtons) {
      const keys = mcpCatalogKeys(catalog, kind);
      const allowed = keys.filter((key) => isMcpItemAllowed(this.access, kind, key)).length;
      tab.setText(t(TAB_KEYS[kind], { allowed, total: keys.length }));
      tab.setAttr("aria-selected", String(kind === this.activeKind));
      tab.setAttr("tabindex", kind === this.activeKind ? "0" : "-1");
    }
  }

  private renderPanel(panel: HTMLElement, catalog: McpCatalogSnapshot): void {
    const { t } = this.options;
    const kind = this.activeKind;
    const items: McpCatalogItem[] =
      kind === "tool" ? catalog.tools : kind === "prompt" ? catalog.prompts : catalog.resources;
    if (!catalog.supports[SUPPORT_FIELDS[kind]] && items.length === 0) {
      panel.createDiv({ cls: "attest-mcp-catalog__empty", text: t("mcp.catalog.unsupported") });
      return;
    }
    if (items.length === 0) {
      panel.createDiv({ cls: "attest-mcp-catalog__empty", text: t(EMPTY_KEYS[kind]) });
      return;
    }
    const actions = panel.createDiv({ cls: "attest-mcp-catalog__actions" });
    for (const allowed of [true, false]) {
      const button = actions.createEl("button", {
        text: t(allowed ? "mcp.catalog.allowAll" : "mcp.catalog.denyAll"),
        attr: { type: "button" },
      });
      button.addEventListener("click", () => {
        this.access = setAllMcpItemsAllowed(
          this.access,
          kind,
          mcpCatalogKeys(catalog, kind),
          allowed,
        );
        this.accessTouched = true;
        this.redraw();
      });
    }
    if (kind !== "tool") {
      panel.createDiv({
        cls: "attest-mcp-catalog__hint",
        text: t(kind === "prompt" ? "mcp.catalog.hint.prompt" : "mcp.catalog.hint.resource", {
          tool: this.serviceToolName(kind),
        }),
      });
    }
    if (catalog.truncated) {
      panel.createDiv({
        cls: "attest-mcp-catalog__hint",
        text: t("mcp.catalog.truncated", { count: items.length }),
      });
    }
    const list = panel.createDiv({ cls: "attest-mcp-catalog__list" });
    this.renderPage(panel, list, items, 0);
  }

  private serviceToolName(kind: "prompt" | "resource"): string {
    const base = this.options.profile ?? this.options.buildDraft();
    return mcpServiceToolName(
      this.options.profiles ?? [],
      { ...base, ...(this.catalog ? { catalog: this.catalog } : {}), modelAccess: this.access },
      kind,
    );
  }

  private renderPage(
    panel: HTMLElement,
    list: HTMLElement,
    items: McpCatalogItem[],
    start: number,
  ): void {
    const kind = this.activeKind;
    for (const item of items.slice(start, start + PAGE_SIZE)) {
      const key = mcpItemKey(kind, item);
      renderMcpCatalogRow(list, item, {
        t: this.options.t,
        kind,
        allowed: isMcpItemAllowed(this.access, kind, key),
        readOnly: false,
        onToggle: (allowed) => {
          this.access = setMcpItemAllowed(this.access, kind, key, allowed);
          this.accessTouched = true;
          this.updateTabLabels();
        },
      });
    }
    const end = start + PAGE_SIZE;
    if (end >= items.length) return;
    const more = panel.createEl("button", {
      cls: "attest-mcp-catalog__more",
      text: this.options.t("mcp.catalog.more"),
      attr: { type: "button" },
    });
    more.addEventListener("click", () => {
      more.remove();
      this.renderPage(panel, list, items, end);
    });
  }

  private isStale(): boolean {
    const draft = this.options.buildDraft();
    return this.applyTo(draft).catalogStale === true;
  }

  private async check(): Promise<void> {
    if (this.controller) {
      this.controller.abort();
      this.controller = undefined;
      this.redraw();
      return;
    }
    const client = this.options.client;
    if (!client || this.disposed) return;
    const draft = this.options.buildDraft();
    const started = JSON.stringify(draft.transport);
    const controller = new AbortController();
    this.controller = controller;
    this.redraw();
    let outcome;
    try {
      const received = await untilAborted(
        client.inspect(draft, controller.signal),
        controller.signal,
      );
      const catalog = readMcpCatalogSnapshot(received);
      outcome = catalog
        ? ({ ok: true, catalog } as const)
        : mcpCheckFailure(draft, new McpError("mcp-invalid-response"), this.nowIso());
    } catch (error) {
      outcome = controller.signal.aborted
        ? undefined
        : mcpCheckFailure(draft, error, this.nowIso());
    }
    if (this.controller === controller) this.controller = undefined;
    if (
      !outcome ||
      this.disposed ||
      JSON.stringify(this.options.buildDraft().transport) !== started
    ) {
      this.redraw();
      return;
    }
    if (outcome.ok) {
      this.catalog = outcome.catalog;
      this.lastCheckError = undefined;
      this.windowCheck = {
        catalog: outcome.catalog,
        fingerprint: mcpTransportFingerprint(draft.transport),
      };
    } else {
      this.lastCheckError = outcome.error;
      this.windowCheck = { ...this.windowCheck, error: outcome.error };
    }
    this.redraw();
  }

  private nowIso(): string {
    return this.options.now().toISOString();
  }
}
