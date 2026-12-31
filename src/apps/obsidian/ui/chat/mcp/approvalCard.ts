import type { MessageKey, Translate } from "@adapters/i18n";
import type { McpApprovalChoice, McpPendingApproval } from "@application/use-cases/mcp";
import type { McpApprovalRequest } from "@application/ports";
import { boundMcpValue, revealMcpHiddenChars } from "@core/mcp";

export const MCP_APPROVAL_ARGUMENTS_CHARS = 20_000;

export interface McpApprovalCardsOptions {
  t: Translate;
  pending: McpPendingApproval[];
  onResolve: (id: string, choice: McpApprovalChoice) => void;
}

const TITLE_KEYS = {
  tool: "mcp.approval.title.tool",
  prompt: "mcp.approval.title.prompt",
  resource: "mcp.approval.title.resource",
} as const;

const formatted = new WeakMap<McpApprovalRequest, string>();

/** Formats model-supplied call arguments as bounded text with hidden characters made visible; it never throws and notes any cut. */
export function formatMcpApprovalArguments(args: unknown, t: Translate): string {
  let text: string;
  let clipped: boolean;
  try {
    const bounded = boundMcpValue(args);
    clipped = bounded.clipped;
    text = revealMcpHiddenChars(JSON.stringify(bounded.value, null, 2) ?? "", true);
  } catch {
    return t("mcp.approval.unreadable");
  }
  if (text.length > MCP_APPROVAL_ARGUMENTS_CHARS) {
    text = text.slice(0, MCP_APPROVAL_ARGUMENTS_CHARS);
    clipped = true;
  }
  return clipped ? `${text}\n${t("mcp.approval.truncated")}` : text;
}

function argumentsText(request: McpApprovalRequest, t: Translate): string {
  let text = formatted.get(request);
  if (text === undefined) {
    text = formatMcpApprovalArguments(request.arguments, t);
    formatted.set(request, text);
  }
  return text;
}

function tagOf(request: McpApprovalRequest): { key: MessageKey; cls: string } {
  if (request.destructive) return { key: "mcp.approval.tag.destructive", cls: "is-destructive" };
  if (request.readOnly) return { key: "mcp.approval.tag.readOnly", cls: "is-read-only" };
  return { key: "mcp.approval.tag.mutating", cls: "is-mutating" };
}

function renderCard(
  parent: HTMLElement,
  item: McpPendingApproval,
  options: McpApprovalCardsOptions,
): void {
  const { t, onResolve } = options;
  const { request } = item;
  const title = t(TITLE_KEYS[request.itemKind] ?? TITLE_KEYS.tool);
  const card = parent.createEl("section", {
    cls: "attest-mcp-approval",
    attr: { "aria-label": title, "data-approval-id": item.id },
  });
  const head = card.createDiv({ cls: "attest-mcp-approval__head" });
  head.createSpan({ cls: "attest-mcp-approval__title", text: title });
  const tag = tagOf(request);
  head.createSpan({ cls: `attest-mcp-approval__tag ${tag.cls}`, text: t(tag.key) });

  const target = card.createDiv({ cls: "attest-mcp-approval__target" });
  target.createSpan({
    cls: "attest-mcp-approval__server",
    text: revealMcpHiddenChars(request.serverName),
  });
  target.createSpan({ cls: "attest-mcp-approval__sep", text: "›" });
  target.createEl("code", {
    cls: "attest-mcp-approval__item",
    text: revealMcpHiddenChars(request.itemName),
  });
  if (request.itemTitle) {
    target.createSpan({
      cls: "attest-mcp-approval__item-title",
      text: `— ${revealMcpHiddenChars(request.itemTitle)}`,
    });
  }

  const args = card.createEl("pre", { cls: "attest-mcp-approval__args" });
  args.setText(argumentsText(request, t));

  const actions = card.createDiv({ cls: "attest-mcp-approval__actions" });
  const button = (choice: McpApprovalChoice, key: MessageKey, cls: string) => {
    const el = actions.createEl("button", {
      cls: `attest-mcp-approval__button ${cls}`,
      text: t(key),
      attr: { type: "button" },
    });
    el.addEventListener("click", () => onResolve(item.id, choice));
  };
  button("allow", "mcp.approval.allow", "mod-cta");
  button("allow-for-chat", "mcp.approval.allowForChat", "");
  actions.createSpan({ cls: "attest-mcp-approval__spacer" });
  button("decline", "mcp.approval.decline", "mod-warning");
  card.createSpan({ cls: "attest-mcp-approval__note", text: t("mcp.approval.note") });
}

/** Redraws the approval cards of the displayed chat in arrival order and hides the block when none wait. */
export function renderMcpApprovalCards(
  containerEl: HTMLElement,
  options: McpApprovalCardsOptions,
): void {
  containerEl.empty();
  containerEl.toggleClass("is-hidden", options.pending.length === 0);
  for (const item of options.pending) renderCard(containerEl, item, options);
}
