import type { McpSchemaParameter } from "@core/mcp";
import type { Translate } from "@adapters/i18n";

/** Renders the parameters of an MCP tool as a table of names, types and descriptions. */
export function renderMcpParameterTable(
  parentEl: HTMLElement,
  parameters: readonly McpSchemaParameter[],
  t: Translate,
): HTMLElement {
  const table = parentEl.createEl("table", { cls: "attest-mcp-catalog__params" });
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
  return table;
}
