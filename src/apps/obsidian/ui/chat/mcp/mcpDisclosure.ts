export interface McpDisclosureRowOptions {
  number: number;
  key: string;
  expanded: Set<string>;
  fillSummary(summaryEl: HTMLElement): void;
  fillDetails?: (detailsEl: HTMLElement) => void;
}

export interface McpDisclosureRow {
  headEl: HTMLElement;
  appendChevron: () => void;
}

/**
 * Renders a numbered row that opens its details on a click anywhere in its head except its own
 * controls. The open state lives in the given set, so it survives a redraw of the list. Controls
 * go into the returned head before the chevron is appended.
 */
export function renderMcpDisclosureRow(
  rowEl: HTMLElement,
  options: McpDisclosureRowOptions,
): McpDisclosureRow {
  const { fillDetails, expanded, key } = options;
  const headEl = rowEl.createDiv({ cls: "attest-mcp-chat__row-head" });
  const selectEl = headEl.createEl(fillDetails ? "button" : "div", {
    cls: "attest-mcp-chat__select",
  });
  selectEl.createSpan({
    cls: "attest-research-plan-branch__number",
    text: String(options.number),
  });
  options.fillSummary(selectEl.createSpan({ cls: "attest-mcp-chat__summary" }));
  if (!fillDetails) return { headEl, appendChevron: () => undefined };

  headEl.addClass("is-expandable");
  selectEl.setAttr("type", "button");
  let detailsEl: HTMLElement | undefined;
  const apply = () => {
    const open = expanded.has(key);
    rowEl.toggleClass("is-expanded", open);
    selectEl.setAttr("aria-expanded", String(open));
    detailsEl?.remove();
    detailsEl = undefined;
    if (!open) return;
    detailsEl = rowEl.createDiv({ cls: "attest-mcp-chat__details" });
    fillDetails(detailsEl);
  };
  apply();
  headEl.addEventListener("click", (event) => {
    const control = (event.target as Element).closest("button");
    if (control && control !== selectEl) return;
    if (!expanded.delete(key)) expanded.add(key);
    apply();
  });
  return {
    headEl,
    appendChevron: () =>
      void headEl.createSpan({
        cls: "attest-research-plan-branch__chevron",
        attr: { "aria-hidden": "true" },
      }),
  };
}
