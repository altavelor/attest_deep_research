import type { Translate } from "@adapters/i18n";
import {
  CHAT_SOURCE_COLUMNS,
  type ChatSourceColumn,
  type ChatSourceRow,
  type ChatSourceSortDirection,
} from "@core/chat/chatSourceRows";

import { SOURCE_FILTERS, type SourceFilter } from "./indexedSourceSearch";
export const CHAT_WEB_INDEX_LIMIT_MB = 50;

export function sourceButton(
  parent: HTMLElement,
  text: string,
  onClick: () => void,
): HTMLButtonElement {
  const button = parent.createEl("button", { text, attr: { type: "button" } });
  button.addEventListener("click", onClick);
  return button;
}

export function sourceStatus(parent: HTMLElement): HTMLParagraphElement {
  return parent.createEl("p", { attr: { role: "status" }, cls: "attest-chat-index__status" });
}

export function renderIndexHeader(parent: HTMLElement, t: Translate, askClear: () => void) {
  const header = parent.createDiv({ cls: "attest-chat-index__header" });
  const info = header.createDiv();
  info.createEl("h2", { text: t("chat.sources.indexTitle") });
  const storage = info.createDiv({ cls: "attest-chat-index__storage" });
  const usage = storage.createSpan();
  const meter = storage.createEl("progress", { attr: { max: String(CHAT_WEB_INDEX_LIMIT_MB) } });
  const pending = sourceStatus(info);
  const clear = sourceButton(header, t("chat.sources.clearPages"), askClear);
  clear.addClass("attest-chat-index__danger");
  clear.disabled = true;

  return {
    update: (pages: number, bytes: number, jobs: number, locked: boolean) => {
      const size = bytes / 1_000_000;
      const maximumFractionDigits = size > 0 && size < 0.1 ? 3 : 1;
      const summary = t("chat.sources.capacity", {
        count: pages.toLocaleString(),
        size: size.toLocaleString(undefined, { maximumFractionDigits }),
        max: CHAT_WEB_INDEX_LIMIT_MB,
      });
      usage.setText(summary);
      meter.value = Math.min(size, CHAT_WEB_INDEX_LIMIT_MB);
      meter.setAttr("aria-label", summary);
      pending.setText(jobs ? t("chat.sources.pending", { count: jobs.toLocaleString() }) : "");
      clear.disabled = locked || (pages === 0 && jobs === 0);
    },
    clear,
  };
}

export function renderIndexFilters(
  parent: HTMLElement,
  t: Translate,
  options: {
    search(): void;
    filter(filter: SourceFilter): void;
    sort(column: ChatSourceColumn): void;
  },
) {
  const toolbar = parent.createDiv({ cls: "attest-chat-index__toolbar" });
  const search = toolbar.createEl("input", {
    cls: "attest-chat-sources-modal__search",
    attr: {
      type: "search",
      placeholder: t("chat.sources.indexSearch"),
      "aria-label": t("chat.sources.indexSearch"),
    },
  });
  search.addEventListener("input", options.search);
  const chips = toolbar.createDiv({
    cls: "attest-chat-index__chips",
    attr: { role: "group", "aria-label": t("chat.sources.filterLabel") },
  });
  const mobile = toolbar.createDiv({ cls: "attest-chat-index__mobile-controls" });
  const filterLabel = mobile.createEl("label", { text: t("chat.sources.filterLabel") });
  const filterChoice = filterLabel.createEl("select");
  filterChoice.addEventListener("change", () => options.filter(filterChoice.value as SourceFilter));
  const filterControls = SOURCE_FILTERS.map((filter) => ({
    filter,
    chip: sourceButton(chips, "", () => options.filter(filter)),
    option: filterChoice.createEl("option", { value: filter }),
  }));
  const sortLabel = mobile.createEl("label", { text: t("chat.sources.sortLabel") });
  const sort = sortLabel.createEl("select");
  for (const column of CHAT_SOURCE_COLUMNS) {
    sort.createEl("option", { value: column, text: t(`chat.sources.column.${column}`) });
  }
  const sortColumn = () => sort.value as ChatSourceColumn;
  sort.addEventListener("change", () => options.sort(sortColumn()));
  const sortDirection = sourceButton(mobile, "", () => options.sort(sortColumn()));
  sortDirection.addClass("attest-chat-index__sort-direction");
  return {
    search,
    update: (
      counts: Record<SourceFilter, number>,
      filter: SourceFilter,
      column: ChatSourceColumn,
      direction: ChatSourceSortDirection,
      locked: boolean,
    ) => {
      for (const entry of filterControls) {
        const text = t("chat.sources.filterCount", {
          filter: t(`chat.sources.filter.${entry.filter}`),
          count: counts[entry.filter].toLocaleString(),
        });
        entry.chip.setText(text);
        entry.chip.setAttr("aria-pressed", String(entry.filter === filter));
        entry.chip.disabled = locked;
        entry.option.setText(text);
      }
      search.disabled = locked;
      filterChoice.disabled = locked;
      filterChoice.value = filter;
      sort.value = column;
      sortDirection.setText(direction === "ascending" ? "↑" : "↓");
      sortDirection.setAttr(
        "aria-label",
        t("chat.sources.sortOption", {
          column: t(`chat.sources.column.${column}`),
          direction: t(`chat.sources.direction.${direction}`),
        }),
      );
    },
  };
}

export function renderSelectionBar(
  parent: HTMLElement,
  t: Translate,
  options: { read(): void; remove(): void; clear(): void },
) {
  const bar = parent.createDiv({ cls: "attest-chat-index__selection" });
  const summary = bar.createSpan({ attr: { role: "status" } });
  const read = sourceButton(bar, t("chat.sources.readAgain"), options.read);
  const remove = sourceButton(bar, t("chat.sources.removePage"), options.remove);
  remove.addClass("attest-chat-index__danger");
  const clear = sourceButton(bar, t("chat.sources.clearSelection"), options.clear);

  return {
    update: (rows: readonly ChatSourceRow[], locked: boolean, canRead: boolean) => {
      bar.hidden = !rows.length;
      summary.setText(
        t("chat.sources.selection", {
          count: rows.length.toLocaleString(),
          size: rows.reduce((total, row) => total + (row.page?.chars ?? 0), 0).toLocaleString(),
        }),
      );
      read.disabled = locked || !canRead;
      remove.disabled = locked || !rows.some((row) => row.page);
      clear.disabled = locked;
    },
    remove,
  };
}

export function renderRemovalConfirmation(
  parent: HTMLElement,
  t: Translate,
  text: string,
  confirm: () => void,
  cancel: () => void,
): void {
  const box = parent.createDiv({
    cls: "attest-chat-index__confirmation",
    attr: { role: "group", "aria-label": text },
  });
  box.createEl("strong", { text });
  box.createEl("p", { text: t("chat.sources.keepCitations") });
  const actions = box.createDiv({ cls: "attest-chat-index__actions" });
  const cancelButton = sourceButton(actions, t("chat.sources.cancel"), cancel);
  sourceButton(actions, t("chat.sources.confirmRemove"), confirm).addClass("mod-warning");
  cancelButton.focus();
}
