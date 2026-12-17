import {
  describeMcpSchema,
  type McpItemKind,
  type McpPromptSummary,
  type McpResourceSummary,
  type McpToolSummary,
} from "@core/mcp";
import type { Translate } from "@adapters/i18n";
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

/** Renders one catalog item with its details and the switch that allows it to the model. */
export function renderMcpCatalogRow(
  listEl: HTMLElement,
  item: McpCatalogItem,
  options: McpCatalogRowOptions,
): void {
  const row = listEl.createDiv({ cls: "attest-mcp-catalog__row" });
  const main = row.createDiv({ cls: "attest-mcp-catalog__row-main" });
  const head = main.createDiv({ cls: "attest-mcp-catalog__row-head" });
  if (options.kind === "resource") {
    renderResource(head, main, item as McpResourceSummary, options.t);
  } else {
    head.createSpan({ cls: "attest-mcp-catalog__name", text: item.name });
    if (item.title) head.createSpan({ cls: "attest-mcp-catalog__title", text: item.title });
  }
  if (options.kind === "tool") renderToolTags(head, item as McpToolSummary, options.t);
  const deniedLabel = head.createSpan({
    cls: "attest-mcp-catalog__denied",
    text: options.t("mcp.catalog.denied"),
  });
  if (item.description) renderDescription(main, item.description, options.t);
  if (options.kind === "tool") renderParameters(main, item as McpToolSummary, options.t);
  if (options.kind === "prompt") renderArguments(main, item as McpPromptSummary, options.t);

  const update = (allowed: boolean) => {
    row.toggleClass("is-denied", !allowed);
    deniedLabel.toggleClass("is-hidden", allowed);
  };
  update(options.allowed);
  if (options.readOnly) return;
  const toggle = row.createEl("button", {
    cls: "attest-mcp-catalog__switch",
    attr: {
      type: "button",
      role: "switch",
      "aria-label": options.t("mcp.catalog.switch", { name: item.name }),
    },
  });
  let allowed = options.allowed;
  toggle.setAttr("aria-checked", String(allowed));
  toggle.addEventListener("click", () => {
    allowed = !allowed;
    toggle.setAttr("aria-checked", String(allowed));
    update(allowed);
    options.onToggle(allowed);
  });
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

function renderDescription(main: HTMLElement, description: string, t: Translate): void {
  const text = main.createDiv({ cls: "attest-mcp-catalog__desc", text: description });
  if (description.length <= COLLAPSED_DESCRIPTION_CHARS) return;
  text.addClass("is-clamped");
  const toggle = main.createEl("button", {
    cls: "attest-mcp-catalog__link",
    text: t("mcp.catalog.showFull"),
    attr: { type: "button", "aria-expanded": "false" },
  });
  toggle.addEventListener("click", () => {
    const expanded = text.hasClass("is-clamped");
    text.toggleClass("is-clamped", !expanded);
    toggle.setAttr("aria-expanded", String(expanded));
    toggle.setText(t(expanded ? "mcp.catalog.showLess" : "mcp.catalog.showFull"));
  });
}

function renderParameters(main: HTMLElement, tool: McpToolSummary, t: Translate): void {
  const parameters = describeMcpSchema(tool.inputSchema);
  if (parameters.length === 0) return;
  const toggle = main.createEl("button", {
    cls: "attest-mcp-catalog__link",
    text: t("mcp.catalog.parameters", { count: parameters.length }),
    attr: { type: "button", "aria-expanded": "false" },
  });
  let table: HTMLElement | undefined;
  toggle.addEventListener("click", () => {
    if (table) {
      table.remove();
      table = undefined;
      toggle.setAttr("aria-expanded", "false");
      return;
    }
    table = main.createEl("table", { cls: "attest-mcp-catalog__params" });
    const header = table.createEl("tr");
    for (const key of [
      "mcp.catalog.param.name",
      "mcp.catalog.param.type",
      "mcp.catalog.param.description",
    ] as const) {
      header.createEl("th", { text: t(key) });
    }
    for (const parameter of parameters) {
      const line = table.createEl("tr");
      line.createEl("td", {
        cls: "attest-mcp-catalog__name",
        text: parameter.required ? `${parameter.name} *` : parameter.name,
      });
      line.createEl("td", { text: parameter.type });
      line.createEl("td", { text: parameter.description ?? "" });
    }
    toggle.setAttr("aria-expanded", "true");
  });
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
