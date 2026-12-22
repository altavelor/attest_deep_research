import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { isAttachedFilePath } from "@core/chat/attachedFile";
import {
  chatSourceCitationCount,
  chatSourceFolder,
  chatSourceFragmentCount,
  chatSourceSite,
  type ChatSourceColumn,
  type ChatSourceRow,
  type ChatSourceSortDirection,
} from "@core/chat/chatSourceRows";
import { boundedDisplayText } from "./registrySourceDetails";
import { sourceButton } from "./indexedSourcesControls";
import { renderSourceTags } from "./indexedSourceTags";

export function renderSourceTable(
  parent: HTMLElement,
  t: Translate,
  options: {
    columns: readonly ChatSourceColumn[];
    selectAll?: () => void;
    sort(column: ChatSourceColumn): void;
  },
) {
  const scroll = parent.createDiv({ cls: "attest-chat-index__list" });
  const table = scroll.createEl("table", {
    cls: "attest-chat-index__table",
    attr: { role: "table", "aria-label": t("chat.sources.indexTitle") },
  });
  const heading = table
    .createEl("thead", { attr: { role: "rowgroup" } })
    .createEl("tr", { attr: { role: "row" } });
  let selectAll: HTMLInputElement | undefined;
  if (options.selectAll) {
    const selectCell = heading.createEl("th", {
      cls: "attest-chat-index__pick",
      attr: { scope: "col", role: "columnheader" },
    });
    selectAll = selectCell.createEl("label").createEl("input", {
      attr: { type: "checkbox", "aria-label": t("chat.sources.selectAll") },
    });
    selectAll.addEventListener("change", options.selectAll);
  }
  const headers = options.columns.map((column) => {
    const cell = heading.createEl("th", {
      cls: `attest-chat-index__${column}`,
      attr: { scope: "col", role: "columnheader" },
    });
    const label = t(`chat.sources.column.${column}`);
    const button = sourceButton(cell, label, () => options.sort(column));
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

type TextColumn = Exclude<ChatSourceColumn, "title" | "tags">;

const cellText: Record<TextColumn, (row: ChatSourceRow) => string> = {
  site: chatSourceSite,
  folder: chatSourceFolder,
  size: (row) => row.page?.chars.toLocaleString() ?? "",
  fragments: (row) => chatSourceFragmentCount(row.source).toLocaleString(),
  fetched: (row) => dateText(row.page?.fetchedAt),
  modified: (row) => dateText(row.modifiedAt),
  citations: (row) => chatSourceCitationCount(row.source).toLocaleString(),
};

function dateText(value: string | number | undefined): string {
  return value ? new Date(value).toLocaleDateString() : "";
}

export function renderSourceRow(
  parent: HTMLElement,
  row: ChatSourceRow,
  columns: readonly ChatSourceColumn[],
  t: Translate,
  options: { select?: (row: ChatSourceRow) => void; toggle(row: ChatSourceRow): void },
) {
  const tr = parent.createEl("tr", {
    cls: "attest-chat-index__row",
    attr: { role: "row" },
  });
  const title = boundedDisplayText(row.title, 160);
  const { select } = options;
  let checkbox: HTMLInputElement | undefined;
  if (select) {
    const pick = tr.createEl("td", { cls: "attest-chat-index__pick", attr: { role: "cell" } });
    checkbox = pick.createEl("label").createEl("input", {
      attr: { type: "checkbox", "aria-label": t("chat.sources.selectRow", { title }) },
    });
    checkbox.addEventListener("change", () => select(row));
  }
  const titleCell = cell(tr, "title", "");
  const toggle = sourceButton(titleCell, "", () => options.toggle(row));
  toggle.setAttr("title", title);
  toggle.setAttr("aria-expanded", "false");
  const marker = toggle.createSpan({
    cls: "attest-chat-index__disclosure",
    attr: { "aria-hidden": "true" },
    text: "▸",
  });
  if (isAttachedFilePath(row.address)) {
    setIcon(toggle.createSpan({ attr: { "aria-hidden": "true" } }), "monitor");
  }
  toggle.createSpan({ text: title, cls: "attest-chat-index__ellipsis", attr: { dir: "auto" } });
  tr.addEventListener("click", (event) => {
    const target = event.target as Partial<Element> | null;
    if (typeof target?.closest !== "function" || target.closest("button, input, label")) return;
    options.toggle(row);
    toggle.focus();
  });
  for (const column of columns) {
    if (column === "title") continue;
    if (column === "tags") renderSourceTags(cell(tr, column, ""), row.tags, t);
    else cell(tr, column, cellText[column](row));
  }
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
  const row = createEl("tr", {
    cls: `attest-chat-index__${kind}-row`,
    attr: { role: "row" },
  });
  after.after(row);
  return row.createEl("td", {
    attr: { colspan: String(after.childElementCount), role: "cell" },
  });
}
