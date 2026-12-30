import { mcpTransportAvailable, type ChatMcpServer } from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { renderMcpIconButton } from "./mcpIconButton";

export interface McpMasterState {
  on: number;
  total: number;
  checked: boolean | "mixed";
}

export interface McpMasterRowContext {
  t: Translate;
  desktop: boolean;
  onToggleAll(enabled: boolean): void;
  onReset(): void;
}

/** Counts the servers whose transport runs on this platform and tells whether all, none or some of them are on. */
export function mcpMasterState(
  servers: readonly ChatMcpServer[],
  desktop: boolean,
): McpMasterState {
  const available = servers.filter((server) =>
    mcpTransportAvailable(server.profile.transport.kind, desktop),
  );
  const on = available.filter((server) => server.enabled).length;
  const total = available.length;
  return { on, total, checked: on === 0 ? false : on === total ? true : "mixed" };
}

/** Renders the first row of the list: the count of servers on, Reset, and the switch that turns every available server on or off. */
export function renderMcpMasterRow(
  listEl: HTMLElement,
  servers: readonly ChatMcpServer[],
  ctx: McpMasterRowContext,
): void {
  const { t } = ctx;
  const state = mcpMasterState(servers, ctx.desktop);
  const rowEl = listEl.createDiv({ cls: "attest-mcp-chat__server attest-mcp-chat__master" });
  const headEl = rowEl.createDiv({
    cls: "attest-mcp-chat__row-head attest-mcp-chat__server-head",
  });
  const titleEl = headEl
    .createDiv({ cls: "attest-mcp-chat__select" })
    .createSpan({ cls: "attest-mcp-chat__summary" })
    .createSpan({ cls: "attest-mcp-chat__title" });
  titleEl.createSpan({ cls: "attest-mcp-chat__server-name", text: t("mcp.chatModal.all") });
  titleEl.createSpan({
    cls: "attest-mcp-chat__master-count",
    text: ` · ${t("mcp.chatModal.allCount", { on: state.on, total: state.total })}`,
  });

  renderMcpIconButton(headEl, {
    cls: "attest-mcp-chat__reset",
    icon: "undo-2",
    label: t("mcp.chatModal.resetTooltip"),
    disabled: !servers.some((server) => server.overridden),
    onClick: () => ctx.onReset(),
  });
  const switchEl = headEl.createEl("button", {
    cls: `attest-mcp-chat__switch${state.checked === true ? " is-enabled" : ""}${state.checked === "mixed" ? " is-mixed" : ""}`,
    attr: {
      type: "button",
      role: "switch",
      "aria-checked": String(state.checked),
      "aria-label": t("mcp.chatModal.switchAll"),
    },
  });
  switchEl.disabled = state.total === 0;
  switchEl.addEventListener("click", () => ctx.onToggleAll(state.checked !== true));
}
