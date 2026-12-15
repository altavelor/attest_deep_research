import type { Translate } from "@adapters/i18n";
import type { ChatWebHit } from "@application/ports";
import {
  sortChatSources,
  type ChatSourceColumn,
  type ChatSourceFilter,
  type ChatSourceRow,
  type ChatSourceSortDirection,
} from "@core/chat/chatSourceRows";
import { CHAT_SOURCE_RENDER_BATCH } from "./RegistrySourcesModal";
import { focusRevision } from "./registrySourceDetails";
import { renderIndexFilters, sourceButton, sourceStatus } from "./indexedSourcesControls";
import { renderSearchPassages } from "./indexedSourceDetails";
import { selectSourceRows } from "./indexedSourceSearch";
import { renderSourceRow, renderSourceTable, sourceRowPanel } from "./indexedSourceTable";

interface SourceListOptions {
  t: Translate;
  columns: readonly ChatSourceColumn[];
  filters: readonly ChatSourceFilter[];
  searchLabel: string;
  emptyText: string;
  loading(): boolean;
  locked(): boolean;
  busy?(): boolean;
  searchInput(): void;
  details(panel: HTMLElement, row: ChatSourceRow): HTMLButtonElement[];
  filterChanged?(): void;
  renderActions?(container: HTMLElement): void;
  selection?: { toggle(row: ChatSourceRow): void; all(): void };
  rendered?(): void;
}

/** One tab's filters, search box and table of sources, with a single expanded row. */
export class SourceList {
  searching = false;
  wordsOnly = false;
  highlights = new Map<string, ChatWebHit[]>();
  failure?: string;
  private rows: ChatSourceRow[] = [];
  private matches: ChatSourceRow[] = [];
  private filter: ChatSourceFilter = "all";
  private column: ChatSourceColumn = "tags";
  private direction: ChatSourceSortDirection = "ascending";
  private batch = CHAT_SOURCE_RENDER_BATCH;
  private expanded?: string;
  private details?: { key: string; panel: HTMLElement; buttons: HTMLButtonElement[] };
  private readonly rowControls = new Map<string, ReturnType<typeof renderSourceRow>>();

  private readonly filters;
  private readonly status;
  private readonly empty;
  private readonly table;
  private readonly shown;
  private readonly loadMore;

  constructor(
    container: HTMLElement,
    private readonly options: SourceListOptions,
  ) {
    const { t, selection } = options;
    this.filters = renderIndexFilters(container, t, {
      searchLabel: options.searchLabel,
      filters: options.filters,
      columns: options.columns,
      search: () => options.searchInput(),
      filter: (filter) => this.changeFilter(filter),
      sort: (column) => this.changeSort(column),
    });
    options.renderActions?.(container);
    this.status = sourceStatus(container);
    this.empty = sourceStatus(container);
    this.table = renderSourceTable(container, t, {
      columns: options.columns,
      ...(selection ? { selectAll: () => selection.all() } : {}),
      sort: (column) => this.changeSort(column),
    });
    const footer = container.createDiv({ cls: "attest-chat-index__footer" });
    this.shown = sourceStatus(footer);
    this.loadMore = sourceButton(footer, t("chat.sources.loadMore"), () => this.showMore());
  }

  get searchBox(): HTMLInputElement {
    return this.filters.search;
  }

  get query(): string {
    return this.searchBox.value.trim();
  }

  get visible(): readonly ChatSourceRow[] {
    return this.matches;
  }

  setStatus(text: string): void {
    this.status.setText(text);
  }

  setRows(rows: ChatSourceRow[]): void {
    this.rows = rows;
    this.details = undefined;
  }

  /** Drops the filter, the search text and the expanded row, as leaving the tab does. */
  leave(): void {
    this.filter = "all";
    this.searchBox.value = "";
    this.highlights = new Map();
    this.wordsOnly = false;
    this.expanded = undefined;
    this.batch = CHAT_SOURCE_RENDER_BATCH;
    this.render();
  }

  expandRevision(revisionId: string): void {
    this.expanded = this.rows.find((row) =>
      row.source?.revisions.some(({ id }) => id === revisionId),
    )?.key;
  }

  focusExpanded(): void {
    if (this.expanded) focusRevision(this.table.body);
  }

  restoreFocus(): void {
    ((this.expanded && this.rowControls.get(this.expanded)?.toggle) || this.searchBox).focus();
  }

  redrawDetails(): void {
    this.details?.panel.parentElement?.remove();
    this.details = undefined;
    this.renderDetails();
  }

  render(): void {
    const { body } = this.table;
    const active = body.ownerDocument.activeElement as HTMLElement | null;
    const detailsFocus = this.details?.panel.contains(active);
    const { counts, rows } = selectSourceRows(
      this.rows,
      this.options.filters,
      this.filter,
      this.query.toLowerCase(),
      this.highlights,
    );
    this.matches = sortChatSources(rows, this.column, this.direction);
    this.filters.update(counts, this.filter, this.column, this.direction, this.options.locked());
    this.table.sort(this.column, this.direction);
    this.table.scroll.hidden = this.rows.length === 0;
    this.rowControls.clear();
    body.empty();
    this.renderMoreRows();
    this.renderDetails();
    if (detailsFocus && active?.isConnected) active.focus();
    this.empty.setText(this.emptyMessage());
    if (!this.options.busy?.()) this.status.setText(this.statusMessage());
    this.options.rendered?.();
  }

  updateSelection(selection: ReadonlySet<string>, locked: boolean): void {
    const { selectAll } = this.table;
    if (selectAll) {
      const picked = this.matches.filter(({ key }) => selection.has(key)).length;
      selectAll.checked = this.matches.length > 0 && picked === this.matches.length;
      selectAll.indeterminate = picked > 0 && picked < this.matches.length;
      selectAll.disabled = locked || this.matches.length === 0;
    }
    for (const [key, { checkbox }] of this.rowControls) {
      if (!checkbox) continue;
      checkbox.checked = selection.has(key);
      checkbox.disabled = locked;
    }
    for (const button of this.details?.buttons ?? []) button.disabled = locked;
  }

  private emptyMessage(): string {
    if (this.rows.length) {
      return this.matches.length || this.searching ? "" : this.options.t("chat.sources.noMatches");
    }
    return this.options.loading() ? "" : (this.failure ?? this.options.emptyText);
  }

  private statusMessage(): string {
    const status = this.options.loading()
      ? "loadingIndex"
      : this.searching
        ? "searching"
        : this.wordsOnly
          ? "searchWordsOnly"
          : undefined;
    return status ? this.options.t(`chat.sources.${status}`) : "";
  }

  private changeFilter(filter: ChatSourceFilter): void {
    if (this.filter === filter || this.options.locked()) return;
    this.filter = filter;
    this.batch = CHAT_SOURCE_RENDER_BATCH;
    this.options.filterChanged?.();
    this.render();
  }

  private changeSort(column: ChatSourceColumn): void {
    this.direction =
      this.column === column && this.direction === "ascending" ? "descending" : "ascending";
    this.column = column;
    this.render();
  }

  private showMore(): void {
    const previous = new Set(this.rowControls.keys());
    this.batch += CHAT_SOURCE_RENDER_BATCH;
    this.renderMoreRows();
    this.options.rendered?.();
    if (this.loadMore.hidden) {
      const next = [...this.rowControls].find(([key]) => !previous.has(key));
      next?.[1].toggle.focus();
    }
  }

  private renderMoreRows(): void {
    const { body } = this.table;
    const { t, columns, selection } = this.options;
    const pinned = this.matches.find(
      ({ key }, index) => key === this.expanded && index >= this.batch,
    );
    const visible = this.matches.slice(0, this.batch);
    if (pinned) visible.push(pinned);
    const expandedIndex = visible.findIndex(({ key }) => key === this.expanded);
    const expandedNode = this.expanded && this.rowControls.get(this.expanded)?.tr;
    for (const [index, row] of visible.entries()) {
      if (this.rowControls.has(row.key)) continue;
      const control = renderSourceRow(body, row, columns, t, {
        ...(selection ? { select: (current) => selection.toggle(current) } : {}),
        toggle: (current) => this.toggleDetails(current),
      });
      if (expandedNode && index < expandedIndex) expandedNode.before(control.tr);
      this.rowControls.set(row.key, control);
      const hits = row.page && this.highlights.get(row.page.evidenceId);
      if (hits?.length) renderSearchPassages(sourceRowPanel(control.tr, "passages"), hits, t);
    }
    this.loadMore.hidden = this.rowControls.size >= this.matches.length;
    this.shown.setText(
      this.rows.length
        ? t("chat.sources.shown", {
            shown: this.rowControls.size.toLocaleString(),
            total: this.matches.length.toLocaleString(),
          })
        : "",
    );
  }

  private toggleDetails(row: ChatSourceRow): void {
    const oldIndex = this.matches.findIndex(({ key }) => key === this.expanded);
    this.expanded = this.expanded === row.key ? undefined : row.key;
    if (oldIndex >= this.batch) {
      this.render();
      (this.rowControls.get(row.key)?.toggle ?? this.loadMore).focus();
      return;
    }
    this.renderDetails();
    this.options.rendered?.();
  }

  private renderDetails(): void {
    const row = this.matches.find(({ key }) => key === this.expanded);
    const control = row && this.rowControls.get(row.key);
    if (this.details?.key !== this.expanded || !control) {
      this.details?.panel.parentElement?.remove();
      this.details = undefined;
    }
    for (const [key, node] of this.rowControls) node.expanded(key === this.expanded);
    if (!row || !control) return;
    if (!this.details) {
      const panel = sourceRowPanel(control.tr, "details");
      this.details = { key: row.key, panel, buttons: this.options.details(panel, row) };
    } else {
      const detailRow = this.details.panel.parentElement;
      if (detailRow && detailRow.previousElementSibling !== control.tr) control.tr.after(detailRow);
    }
  }
}
