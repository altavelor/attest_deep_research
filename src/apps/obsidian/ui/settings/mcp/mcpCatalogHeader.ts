import {
  MCP_ITEM_KINDS,
  type McpCatalogSnapshot,
  type McpCheckError,
  type McpItemKind,
} from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { toError } from "@shared";
import { mcpErrorText } from "@apps/obsidian/ui/shared/mcpErrorText";
import { mcpCheckedWhen } from "./mcpCatalogText";

export interface McpCatalogHeaderOptions {
  t: Translate;
  catalog?: McpCatalogSnapshot;
  checking: boolean;
  now: Date;
  onCheck(): void;
}

/** Renders the read-only catalog summary shown on platforms that cannot check a server. */
export function renderMcpDesktopSummary(
  hostEl: HTMLElement,
  t: Translate,
  catalog: McpCatalogSnapshot | undefined,
): void {
  hostEl.createDiv({
    cls: "attest-mcp-catalog__hint",
    text: catalog
      ? t("mcp.catalog.desktop", {
          count: catalog.tools.length,
          date: new Date(catalog.checkedAt).toLocaleDateString(),
        })
      : t("mcp.catalog.desktopNone"),
  });
}

/** Renders the server line, the check button and the instructions, and returns the outdated mark. */
export function renderMcpCatalogHeader(
  hostEl: HTMLElement,
  options: McpCatalogHeaderOptions,
): HTMLElement | undefined {
  const { t, catalog, checking } = options;
  const header = hostEl.createDiv({ cls: "attest-mcp-catalog__header" });
  const info = header.createDiv({ cls: "attest-mcp-catalog__info" });
  let staleEl: HTMLElement | undefined;
  if (catalog) {
    const { name, version } = catalog.serverInfo;
    info.createDiv({
      cls: "attest-mcp-catalog__server",
      text: version ? `${name} ${version}` : name,
    });
    info.createDiv({
      cls: "attest-mcp-catalog__meta",
      text: t("mcp.catalog.meta", {
        protocol: catalog.protocolVersion,
        when: mcpCheckedWhen(t, catalog.checkedAt, options.now),
      }),
    });
    staleEl = info.createDiv({ cls: "attest-mcp-catalog__stale", text: t("mcp.catalog.stale") });
  }
  const button = header.createEl("button", {
    cls: `attest-mcp-catalog__check${checking ? " is-checking" : ""}`,
    text: checking ? t("mcp.catalog.cancel") : t("mcp.settings.check"),
    attr: { type: "button" },
  });
  button.addEventListener("click", () => options.onCheck());
  if (catalog?.instructions) {
    const details = hostEl.createEl("details", { cls: "attest-mcp-catalog__instructions" });
    details.createEl("summary", { text: t("mcp.catalog.instructions") });
    details.createDiv({ text: catalog.instructions });
  }
  return staleEl;
}

/** Renders the failed check message with a retry button. */
export function renderMcpCheckError(
  hostEl: HTMLElement,
  t: Translate,
  error: McpCheckError,
  onRetry: () => void,
): void {
  const box = hostEl.createDiv({ cls: "attest-mcp-catalog__error", attr: { role: "alert" } });
  box.createSpan({ text: mcpErrorText(t, error.code) });
  const retry = box.createEl("button", {
    text: t("mcp.catalog.retry"),
    attr: { type: "button" },
  });
  retry.addEventListener("click", onRetry);
}

/** Returns the tab a navigation key moves to from the active tab, if any. */
export function mcpTabForKey(key: string, active: McpItemKind): McpItemKind | undefined {
  const order = MCP_ITEM_KINDS;
  const index = order.indexOf(active);
  if (key === "ArrowRight") return order[(index + 1) % order.length];
  if (key === "ArrowLeft") return order[(index + order.length - 1) % order.length];
  if (key === "Home") return order[0];
  if (key === "End") return order[order.length - 1];
  return undefined;
}

/** Settles with the work, or rejects as soon as the signal aborts. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(toError(signal.reason));
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
