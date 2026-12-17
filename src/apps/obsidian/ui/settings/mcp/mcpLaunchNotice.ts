import { mcpEffectiveEnv, revealMcpHiddenChars, type McpStdioTransport } from "@core/mcp";
import type { Translate } from "@adapters/i18n";

export const MCP_LAUNCH_VALUE_CHARS = 4_000;
export const MCP_LAUNCH_ITEMS = 200;

export interface McpLaunchNoticeOptions {
  t: Translate;
  transport: McpStdioTransport;
  onAllow(): void;
}

interface MaskedValue {
  el: HTMLElement;
  text: string;
}

/**
 * Shows everything an unconfirmed local server would start on this device, with a button that
 * allows it. Secret environment values stay masked until the user shows them, and the button
 * stays disabled while any is masked or while a value is too long to show in full.
 */
export function renderMcpLaunchNotice(
  containerEl: HTMLElement,
  options: McpLaunchNoticeOptions,
): void {
  const { t, transport } = options;
  const env = Object.entries(mcpEffectiveEnv(transport));
  const secrets = secretNames(transport);
  const tooLong =
    transport.args.length > MCP_LAUNCH_ITEMS ||
    env.length > MCP_LAUNCH_ITEMS ||
    [transport.command, ...transport.args, transport.cwd ?? "", ...env.flat()].some(
      (value) => revealMcpHiddenChars(value).length > MCP_LAUNCH_VALUE_CHARS,
    );
  const noticeEl = containerEl.createDiv({
    cls: "attest-mcp-modal__notice attest-mcp-modal__launch",
  });
  noticeEl.createDiv({ text: t("mcp.serverModal.launch.notice") });
  const listEl = noticeEl.createEl("dl", { cls: "attest-mcp-modal__launch-list" });
  const value = (text: string) =>
    listEl.createEl("dd", { cls: "attest-mcp-modal__launch-value", text: shown(t, text) });
  const row = (label: string, values: string[]) => {
    listEl.createEl("dt", { cls: "attest-mcp-modal__launch-label", text: label });
    values.slice(0, MCP_LAUNCH_ITEMS).forEach(value);
  };
  row(t("mcp.serverModal.launch.command"), [transport.command]);
  if (transport.args.length > 0) row(t("mcp.serverModal.launch.args"), transport.args);
  if (transport.cwd) row(t("mcp.serverModal.launch.cwd"), [transport.cwd]);
  const masked: MaskedValue[] = [];
  if (env.length > 0) {
    listEl.createEl("dt", {
      cls: "attest-mcp-modal__launch-label",
      text: t("mcp.serverModal.launch.env"),
    });
    for (const [name, entryValue] of env.slice(0, MCP_LAUNCH_ITEMS)) {
      const text = `${name}=${entryValue}`;
      if (!secrets.has(name)) {
        value(text);
        continue;
      }
      const el = value(`${name}=(${t("mcp.serverModal.launch.hidden")})`);
      masked.push({ el, text });
    }
  }
  const hintEl = noticeEl.createDiv({ cls: "attest-mcp-modal__launch-hint" });
  const actionsEl = noticeEl.createDiv({ cls: "attest-mcp-modal__launch-actions" });
  const allowEl = actionsEl.createEl("button", {
    cls: "mod-warning attest-mcp-modal__launch-allow",
    text: t("mcp.serverModal.launch.allow"),
    attr: { type: "button" },
  });
  const refresh = () => {
    allowEl.disabled = tooLong || masked.length > 0;
    hintEl.setText(
      tooLong
        ? t("mcp.serverModal.launch.tooLong")
        : masked.length > 0
          ? t("mcp.serverModal.launch.showFirst")
          : "",
    );
  };
  if (masked.length > 0) {
    const showEl = actionsEl.createEl("button", {
      cls: "attest-mcp-modal__launch-show",
      text: t("mcp.serverModal.launch.show"),
      attr: { type: "button" },
    });
    showEl.addEventListener("click", () => {
      for (const entry of masked.splice(0)) entry.el.setText(shown(t, entry.text));
      showEl.remove();
      refresh();
    });
  }
  refresh();
  allowEl.addEventListener("click", () => {
    if (allowEl.disabled) return;
    options.onAllow();
    noticeEl.remove();
  });
}

function secretNames(transport: McpStdioTransport): Set<string> {
  return new Set(transport.env.filter((entry) => entry.secret).map((entry) => entry.name.trim()));
}

function shown(t: Translate, value: string): string {
  const revealed = revealMcpHiddenChars(value);
  if (revealed.length <= MCP_LAUNCH_VALUE_CHARS) return revealed;
  const rest = revealed.length - MCP_LAUNCH_VALUE_CHARS;
  return `${revealed.slice(0, MCP_LAUNCH_VALUE_CHARS)} ${t("mcp.serverModal.launch.clipped", { count: rest })}`;
}
