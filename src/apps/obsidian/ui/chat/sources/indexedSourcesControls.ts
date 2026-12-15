import type { Translate } from "@adapters/i18n";
import type {
  ChatSourceColumn,
  ChatSourceFilter,
  ChatSourceRow,
  ChatSourceSortDirection,
} from "@core/chat/chatSourceRows";

import type { SourceStatusLine } from "./chatSourcesStatus";

export type SourceTab = "web" | "vault";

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

export function renderSourceTabs(
  parent: HTMLElement,
  t: Translate,
  show: (tab: SourceTab) => void,
) {
  const list = parent.createDiv({
    cls: "attest-chat-index__tabs",
    attr: { role: "tablist", "aria-label": t("chat.sources.tabsLabel") },
  });
  const tabOf = (tab: SourceTab) => {
    const label = t(`chat.sources.tab.${tab}`);
    const button = sourceButton(list, label, () => show(tab));
    button.setAttr("role", "tab");
    const panel = parent.createDiv({
      cls: "attest-chat-index__panel",
      attr: { role: "tabpanel", "aria-label": label },
    });
    return { tab, button, panel };
  };
  const web = tabOf("web");
  const vault = tabOf("vault");
  const tabs = [web, vault];
  return {
    panels: { web: web.panel, vault: vault.panel },
    select: (active: SourceTab) => {
      for (const { tab, button, panel } of tabs) {
        button.setAttr("aria-selected", String(tab === active));
        panel.hidden = tab !== active;
      }
    },
    counts: (counts: Record<SourceTab, number>) => {
      for (const { tab, button } of tabs) {
        button.setText(
          t("chat.sources.filterCount", {
            filter: t(`chat.sources.tab.${tab}`),
            count: counts[tab].toLocaleString(),
          }),
        );
      }
    },
  };
}

export function renderStatusLine(parent: HTMLElement) {
  const line = parent.createDiv({ cls: "attest-chat-index__mode", attr: { role: "status" } });
  line.createSpan({ cls: "attest-chat-index__dot", attr: { "aria-hidden": "true" } });
  const label = line.createSpan({ attr: { dir: "auto" } });
  return ({ text, tone }: SourceStatusLine): void => {
    label.setText(text);
    line.setAttr("data-tone", tone);
  };
}

export function renderWebHeader(
  parent: HTMLElement,
  t: Translate,
  limitMb: number,
  askClear: () => void,
) {
  const header = parent.createDiv({ cls: "attest-chat-index__header" });
  const info = header.createDiv();
  const status = renderStatusLine(info);
  const storage = info.createDiv({ cls: "attest-chat-index__storage" });
  const usage = storage.createSpan();
  const meter = storage.createEl("progress", { attr: { max: String(limitMb) } });
  const pending = sourceStatus(info);
  const clear = sourceButton(header, t("chat.sources.clearPages"), askClear);
  clear.addClass("attest-chat-index__danger");
  clear.disabled = true;

  return {
    status,
    update: (
      pages: number,
      bytes: number,
      jobs: number,
      { locked, clearable }: { locked: boolean; clearable: boolean },
    ) => {
      const size = bytes / 1_000_000;
      const maximumFractionDigits = size > 0 && size < 0.1 ? 3 : 1;
      const summary = t("chat.sources.capacity", {
        count: pages.toLocaleString(),
        size: size.toLocaleString(undefined, { maximumFractionDigits }),
        max: limitMb,
      });
      usage.setText(summary);
      meter.value = Math.min(size, limitMb);
      meter.setAttr("aria-label", summary);
      pending.setText(jobs ? t("chat.sources.pending", { count: jobs.toLocaleString() }) : "");
      clear.disabled = locked || !clearable;
    },
    clear,
  };
}

export function renderIndexFilters(
  parent: HTMLElement,
  t: Translate,
  options: {
    searchLabel: string;
    filters: readonly ChatSourceFilter[];
    columns: readonly ChatSourceColumn[];
    search: () => void;
    filter(filter: ChatSourceFilter): void;
    sort(column: ChatSourceColumn): void;
  },
) {
  const toolbar = parent.createDiv({ cls: "attest-chat-index__toolbar" });
  const search = toolbar.createEl("input", {
    cls: "attest-chat-sources-modal__search",
    attr: {
      type: "search",
      placeholder: options.searchLabel,
      "aria-label": options.searchLabel,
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
  filterChoice.addEventListener("change", () =>
    options.filter(filterChoice.value as ChatSourceFilter),
  );
  const filterControls = options.filters.map((filter) => ({
    filter,
    chip: sourceButton(chips, "", () => options.filter(filter)),
    option: filterChoice.createEl("option", { value: filter }),
  }));
  const sortLabel = mobile.createEl("label", { text: t("chat.sources.sortLabel") });
  const sort = sortLabel.createEl("select");
  for (const column of options.columns) {
    sort.createEl("option", { value: column, text: t(`chat.sources.column.${column}`) });
  }
  const sortColumn = () => sort.value as ChatSourceColumn;
  sort.addEventListener("change", () => options.sort(sortColumn()));
  const sortDirection = sourceButton(mobile, "", () => options.sort(sortColumn()));
  sortDirection.addClass("attest-chat-index__sort-direction");
  return {
    search,
    update: (
      counts: ReadonlyMap<ChatSourceFilter, number>,
      filter: ChatSourceFilter,
      column: ChatSourceColumn,
      direction: ChatSourceSortDirection,
      locked: boolean,
    ) => {
      for (const entry of filterControls) {
        const text = t("chat.sources.filterCount", {
          filter: t(`chat.sources.filter.${entry.filter}`),
          count: (counts.get(entry.filter) ?? 0).toLocaleString(),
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
  options: { read: () => void; remove: () => void; clear: () => void },
) {
  const bar = parent.createDiv({ cls: "attest-chat-index__selection" });
  const summary = bar.createSpan({ attr: { role: "status" } });
  const read = sourceButton(bar, "", options.read);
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
      const stored = rows.every((row) => row.tags.storage.includes("web-index"));
      read.setText(t(loadLabelKey(stored)));
      read.hidden = !canRead;
      read.disabled = locked;
      remove.disabled = locked || !rows.some((row) => row.page);
      clear.disabled = locked;
    },
    remove,
  };
}

export function loadLabelKey(
  stored: boolean,
): "chat.sources.loadAgain" | "chat.sources.loadIntoIndex" {
  return stored ? "chat.sources.loadAgain" : "chat.sources.loadIntoIndex";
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
