import {
  describeMcpSchema,
  type McpItemKind,
  type McpPromptSummary,
  type McpResourceSummary,
  type McpToolSummary,
} from "@core/mcp";
import type { Translate } from "@adapters/i18n";
import { renderMcpParameterTable } from "@apps/obsidian/ui/shared/mcpParameterTable";
import { mcpSizeText } from "./mcpCatalogText";

export interface McpCatalogRowOptions {
  t: Translate;
  kind: McpItemKind;
  allowed: boolean;
  readOnly: boolean;
  onToggle(allowed: boolean): void;
}

export type McpCatalogItem = McpToolSummary | McpPromptSummary | McpResourceSummary;

const COLLAPSED_DESCRIPTION_CHARS = 180;

/** Renders one catalog item with the switch that allows it to the model; an item with details opens them on a click on its card. */
export function renderMcpCatalogRow(
  listEl: HTMLElement,
  item: McpCatalogItem,
  options: McpCatalogRowOptions,
): void {
  const { t } = options;
  const row = listEl.createDiv({ cls: "attest-mcp-catalog__row" });
  const main = row.createDiv({ cls: "attest-mcp-catalog__row-main" });
  const summary = main.createDiv({ cls: "attest-mcp-catalog__summary" });
  const head = summary.createDiv({ cls: "attest-mcp-catalog__row-head" });
  if (options.kind === "resource") {
    renderResource(head, summary, item as McpResourceSummary, t);
  } else {
    head.createSpan({ cls: "attest-mcp-catalog__name", text: item.name });
    if (item.title) head.createSpan({ cls: "attest-mcp-catalog__title", text: item.title });
  }
  if (options.kind === "tool") renderToolTags(head, item as McpToolSummary, t);
  const deniedLabel = head.createSpan({
    cls: "attest-mcp-catalog__denied",
    text: t("mcp.catalog.denied"),
  });
  const description = item.description
    ? summary.createDiv({ cls: "attest-mcp-catalog__desc", text: item.description })
    : undefined;
  const clamped = (item.description?.length ?? 0) > COLLAPSED_DESCRIPTION_CHARS;
  description?.toggleClass("is-clamped", clamped);
  const parameters =
    options.kind === "tool" ? describeMcpSchema((item as McpToolSummary).inputSchema) : [];
  if (parameters.length > 0) {
    summary.createDiv({
      cls: "attest-mcp-catalog__meta",
      text: t("mcp.catalog.parameters", { count: parameters.length }),
    });
  }
  if (options.kind === "prompt") renderArguments(summary, item as McpPromptSummary, t);

  const update = (allowed: boolean) => {
    row.toggleClass("is-denied", !allowed);
    deniedLabel.toggleClass("is-hidden", allowed);
  };
  update(options.allowed);
  const toggle = options.readOnly ? undefined : renderSwitch(row, item.name, options, update);
  if (!clamped && parameters.length === 0) return;

  row.addClass("is-expandable");
  row.createSpan({
    cls: "attest-research-plan-branch__chevron",
    attr: { "aria-hidden": "true" },
  });
  summary.setAttr("role", "button");
  summary.setAttr("tabindex", "0");
  summary.setAttr("aria-expanded", "false");
  let table: HTMLElement | undefined;
  const flip = () => {
    const expanded = !row.hasClass("is-expanded");
    row.toggleClass("is-expanded", expanded);
    summary.setAttr("aria-expanded", String(expanded));
    description?.toggleClass("is-clamped", clamped && !expanded);
    table?.remove();
    table =
      expanded && parameters.length > 0 ? renderMcpParameterTable(main, parameters, t) : undefined;
  };
  row.addEventListener("click", (event) => {
    if (toggle?.contains(event.target as Node)) return;
    const selection = row.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && row.contains(selection.anchorNode)) return;
    flip();
  });
  summary.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    flip();
  });
}

function renderSwitch(
  row: HTMLElement,
  name: string,
  options: McpCatalogRowOptions,
  update: (allowed: boolean) => void,
): HTMLElement {
  let allowed = options.allowed;
  const toggle = row.createEl("button", {
    cls: "attest-mcp-catalog__switch",
    attr: {
      type: "button",
      role: "switch",
      "aria-label": options.t("mcp.catalog.switch", { name }),
      "aria-checked": String(allowed),
    },
  });
  toggle.addEventListener("click", () => {
    allowed = !allowed;
    toggle.setAttr("aria-checked", String(allowed));
    update(allowed);
    options.onToggle(allowed);
  });
  return toggle;
}

function renderResource(
  head: HTMLElement,
  main: HTMLElement,
  item: McpResourceSummary,
  t: Translate,
): void {
  head.createSpan({ cls: "attest-mcp-catalog__title", text: item.title ?? item.name });
  const meta = [item.mimeType, item.size === undefined ? undefined : mcpSizeText(t, item.size)]
    .filter(Boolean)
    .join(" · ");
  if (meta) head.createSpan({ cls: "attest-mcp-catalog__meta", text: meta });
  main.createDiv({ cls: "attest-mcp-catalog__name attest-mcp-catalog__uri", text: item.uri });
}

function renderToolTags(head: HTMLElement, tool: McpToolSummary, t: Translate): void {
  const [cls, key] = tool.readOnlyHint
    ? (["is-read-only", "mcp.catalog.tag.readOnly"] as const)
    : tool.destructiveHint
      ? (["is-destructive", "mcp.catalog.tag.destructive"] as const)
      : (["is-mutating", "mcp.catalog.tag.mutating"] as const);
  head.createSpan({ cls: `attest-mcp-catalog__tag ${cls}`, text: t(key) });
}

function renderArguments(main: HTMLElement, prompt: McpPromptSummary, t: Translate): void {
  if (prompt.arguments.length === 0) return;
  const list = main.createDiv({ cls: "attest-mcp-catalog__args" });
  for (const argument of prompt.arguments) {
    const chip = list.createSpan({ cls: "attest-mcp-catalog__name", text: argument.name });
    if (argument.required) chip.setAttr("title", t("mcp.catalog.required"));
    if (argument.required) chip.createSpan({ cls: "attest-mcp-catalog__required", text: " *" });
  }
}
