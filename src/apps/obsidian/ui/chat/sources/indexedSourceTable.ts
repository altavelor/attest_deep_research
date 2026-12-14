import type { Translate } from "@adapters/i18n";
import {
  CHAT_SOURCE_COLUMNS,
  chatSourceCitationCount,
  chatSourceSite,
  type ChatSourceColumn,
  type ChatSourceRow,
  type ChatSourceSortDirection,
} from "@core/chat/chatSourceRows";
import { boundedDisplayText } from "./registrySourceDetails";
import { sourceButton } from "./indexedSourcesControls";

export function renderSourceTable(
  parent: HTMLElement,
  t: Translate,
  actions: { selectAll(): void; sort(column: ChatSourceColumn): void },
) {
  const scroll = parent.createDiv({ cls: "attest-chat-index__list" });
  const table = scroll.createEl("table", {
    cls: "attest-chat-index__table",
    attr: { role: "table", "aria-label": t("chat.sources.indexTitle") },
  });
  const heading = table
    .createEl("thead", { attr: { role: "rowgroup" } })
    .createEl("tr", { attr: { role: "row" } });
  const selectCell = heading.createEl("th", {
    cls: "attest-chat-index__pick",
    attr: { scope: "col", role: "columnheader" },
  });
  const selectAll = selectCell.createEl("label").createEl("input", {
    attr: { type: "checkbox", "aria-label": t("chat.sources.selectAll") },
  });
  selectAll.addEventListener("change", actions.selectAll);
  const headers = CHAT_SOURCE_COLUMNS.map((column) => {
    const cell = heading.createEl("th", {
      cls: `attest-chat-index__${column}`,
      attr: { scope: "col", role: "columnheader" },
    });
    const label = t(`chat.sources.column.${column}`);
    const button = sourceButton(cell, label, () => actions.sort(column));
    button.setAttr("aria-label", t("chat.sources.sortBy", { column: label }));
    const marker = button.createSpan({ attr: { "aria-hidden": "true" } });
    return { column, cell, marker };
  });
  const body = table.createEl("tbody", { attr: { role: "rowgroup" } });
  return {
    scroll,
    body,
    selectAll,
    sort: (column: ChatSourceColumn, direction: ChatSourceSortDirection) => {
      for (const header of headers) {
        const active = header.column === column;
        if (active) header.cell.setAttr("aria-sort", direction);
        else header.cell.removeAttribute("aria-sort");
        header.marker.setText(active ? (direction === "ascending" ? "↑" : "↓") : "");
      }
    },
  };
}

export function renderSourceRow(
  parent: HTMLElement,
  row: ChatSourceRow,
  t: Translate,
  options: { select(row: ChatSourceRow): void; toggle(row: ChatSourceRow): void },
) {
  const tr = parent.createEl("tr", {
    cls: "attest-chat-index__row",
    attr: { role: "row" },
  });
  const pick = tr.createEl("td", { cls: "attest-chat-index__pick", attr: { role: "cell" } });
  const title = boundedDisplayText(row.title, 160);
  const checkbox =
    row.kind === "web"
      ? pick.createEl("label").createEl("input", {
          attr: { type: "checkbox", "aria-label": t("chat.sources.selectRow", { title }) },
        })
      : undefined;
  checkbox?.addEventListener("change", () => options.select(row));
  const titleCell = cell(tr, "title", "");
  const toggle = sourceButton(titleCell, "", () => options.toggle(row));
  toggle.setAttr("title", title);
  toggle.setAttr("aria-expanded", "false");
  const marker = toggle.createSpan({
    cls: "attest-chat-index__disclosure",
    attr: { "aria-hidden": "true" },
    text: "▸",
  });
  toggle.createSpan({ text: title, cls: "attest-chat-index__ellipsis", attr: { dir: "auto" } });
  tr.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || event.target.closest("button, input, label")) return;
    options.toggle(row);
    toggle.focus();
  });
  cell(tr, "site", chatSourceSite(row));
  const stateCell = cell(tr, "state", "");
  if (row.kind === "web") {
    stateCell.createSpan({
      cls: `attest-chat-index__badge is-${row.state}`,
      text: t(`chat.sources.state.${row.state}`),
    });
  }
  cell(tr, "size", row.page?.chars.toLocaleString() ?? "");
  cell(tr, "fetched", row.page?.fetchedAt ? new Date(row.page.fetchedAt).toLocaleDateString() : "");
  cell(tr, "citations", chatSourceCitationCount(row.source).toLocaleString());
  return {
    tr,
    checkbox,
    toggle,
    expanded: (open: boolean) => {
      toggle.setAttr("aria-expanded", String(open));
      marker.setText(open ? "▾" : "▸");
    },
  };
}

function cell(row: HTMLElement, name: ChatSourceColumn, text: string): HTMLElement {
  return row.createEl("td", {
    cls: `attest-chat-index__${name}`,
    text,
    attr: { role: "cell", ...(text ? { title: text } : {}) },
  });
}

export function sourceRowPanel(after: HTMLElement, kind: "details" | "passages"): HTMLElement {
  const row = after.ownerDocument.createElement("tr");
  row.addClass(`attest-chat-index__${kind}-row`);
  row.setAttr("role", "row");
  after.after(row);
  return row.createEl("td", { attr: { colspan: "7", role: "cell" } });
}
