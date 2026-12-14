import { Notice } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { WEB_INDEX_CHAT_LIMIT_MB } from "@adapters/settings";
import type { ChatWebHit, ChatWebPages } from "@application/ports";
import {
  joinChatSources,
  sortChatSources,
  type ChatSourceColumn,
  type ChatSourceRow,
  type ChatSourceSortDirection,
} from "@core/chat/chatSourceRows";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import type { ChatPageReader } from "./ChatPageReader";
import { CHAT_SOURCE_RENDER_BATCH } from "./RegistrySourcesModal";
import { focusRevision, type RevisionActions } from "./registrySourceDetails";
import {
  renderIndexFilters,
  renderIndexHeader,
  renderRemovalConfirmation,
  renderSelectionBar,
  sourceButton,
  sourceStatus,
} from "./indexedSourcesControls";
import { renderIndexedSourceDetails, renderSearchPassages } from "./indexedSourceDetails";
import {
  groupPassages,
  selectSourceRows,
  MAX_PASSAGES,
  type SourceFilter,
} from "./indexedSourceSearch";
import { renderSourceRow, renderSourceTable, sourceRowPanel } from "./indexedSourceTable";

const SEARCH_DEBOUNCE_MS = 150;

interface IndexedSourcesOptions extends RevisionActions {
  pages: ChatWebPages;
  reader?: Pick<ChatPageReader, "readAgain">;
  limitMb?: number;
  logError?(error: unknown): void;
}

export class IndexedSourcesView {
  private readonly lifetime = new AbortController();
  private search?: AbortController;
  private searchTimer?: number;
  private loading = true;
  private busy = false;
  private searching = false;
  private rows: ChatSourceRow[] = [];
  private matches: ChatSourceRow[] = [];
  private highlights = new Map<string, ChatWebHit[]>();
  private wordsOnly = false;
  private filter: SourceFilter = "all";
  private column: ChatSourceColumn = "state";
  private direction: ChatSourceSortDirection = "ascending";
  private batch = CHAT_SOURCE_RENDER_BATCH;
  private selection = new Set<string>();
  private expanded?: string;
  private details?: { key: string; panel: HTMLElement; buttons: HTMLButtonElement[] };
  private focusTarget = true;
  private readonly rowControls = new Map<string, ReturnType<typeof renderSourceRow>>();
  private usage = { pages: 0, bytes: 0, pending: 0 };

  private readonly header;
  private readonly filters;
  private readonly selectedBar;
  private readonly confirmation;
  private readonly status;
  private readonly empty;
  private readonly table;
  private readonly shown;
  private readonly loadMore;

  constructor(
    container: HTMLElement,
    private readonly registry: ConversationSourceRegistry,
    private readonly t: Translate,
    private readonly options: IndexedSourcesOptions,
  ) {
    const limitMb = options.limitMb ?? WEB_INDEX_CHAT_LIMIT_MB.fallback;
    this.header = renderIndexHeader(container, t, limitMb, () => this.askClear());
    this.filters = renderIndexFilters(container, t, {
      search: () => this.scheduleSearch(),
      filter: (filter) => this.changeFilter(filter),
      sort: (column) => this.changeSort(column),
    });
    this.selectedBar = renderSelectionBar(container, t, {
      read: () => this.readAgain(this.selectedRows()),
      remove: () => this.askRemoveSelection(),
      clear: () => {
        this.clearSelection();
        this.filters.search.focus();
      },
    });
    this.confirmation = container.createDiv();
    this.status = sourceStatus(container);
    this.empty = sourceStatus(container);
    this.table = renderSourceTable(container, t, {
      selectAll: () => this.selectAll(),
      sort: (column) => this.changeSort(column),
    });
    const footer = container.createDiv({ cls: "attest-chat-index__footer" });
    this.shown = sourceStatus(footer);
    this.loadMore = sourceButton(footer, t("chat.sources.loadMore"), () => {
      const previous = new Set(this.rowControls.keys());
      this.batch += CHAT_SOURCE_RENDER_BATCH;
      this.renderMoreRows();
      this.renderControls();
      if (this.loadMore.hidden) {
        const next = [...this.rowControls].find(([key]) => !previous.has(key));
        next?.[1].toggle.focus();
      }
    });
    this.status.setText(t("chat.sources.loadingIndex"));
    this.renderRows();
    void this.refresh();
  }

  close(): void {
    this.lifetime.abort();
    this.cancelSearch();
    this.rowControls.clear();
    this.details = undefined;
  }

  private async refresh(): Promise<void> {
    const { pages, logError } = this.options;
    const { signal } = this.lifetime;
    let countAvailable = false;
    try {
      const [records, bytes, { pending }] = await Promise.all([
        pages.list(),
        pages.size(),
        pages.settle({ timeoutMs: 0, signal }),
      ]);
      if (signal.aborted) return;
      this.usage = { pages: records.length, bytes, pending };
      this.rows = joinChatSources(this.registry, records);
      countAvailable = true;
    } catch (error) {
      if (signal.aborted) return;
      logError?.(error);
      new Notice(this.t("chat.sources.indexError"));
      if (this.loading) this.rows = joinChatSources(this.registry, []);
    }
    if (this.focusTarget && this.options.targetRevisionId) {
      this.expanded = this.rows.find((row) =>
        row.source?.revisions.some(({ id }) => id === this.options.targetRevisionId),
      )?.key;
    }
    this.loading = false;
    this.details = undefined;
    this.empty.setText(countAvailable || this.rows.length ? "" : this.t("chat.sources.indexError"));
    await this.searchNow();
    if (signal.aborted) return;
    if (this.focusTarget && this.expanded) focusRevision(this.table.body);
    this.focusTarget = false;
  }

  private scheduleSearch(): void {
    if (this.locked()) return;
    this.cancelSearch();
    this.clearSelection();
    this.searching = true;
    this.renderControls();
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = undefined;
      void this.searchNow();
    }, SEARCH_DEBOUNCE_MS);
  }

  private cancelSearch(): void {
    if (this.searchTimer !== undefined) window.clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
    this.search?.abort();
    this.search = undefined;
  }

  private async searchNow(): Promise<void> {
    this.cancelSearch();
    const query = this.filters.search.value.trim();
    this.highlights = new Map();
    this.wordsOnly = false;
    this.searching = query.length >= 3 && this.usage.pages > 0;
    this.renderRows();
    if (!this.searching) return;
    const search = (this.search = new AbortController());
    try {
      const { hits, matches } = await this.options.pages.search(query, {
        limit: MAX_PASSAGES,
        signal: search.signal,
      });
      if (search.signal.aborted) return;
      this.highlights = groupPassages(hits);
      this.wordsOnly = matches === "words";
    } catch (error) {
      if (search.signal.aborted) return;
      this.options.logError?.(error);
      new Notice(this.t("chat.sources.indexError"));
    }
    if (search.signal.aborted) return;
    this.search = undefined;
    this.searching = false;
    this.renderRows();
  }

  private changeFilter(filter: SourceFilter): void {
    if (this.filter === filter || this.locked()) return;
    this.filter = filter;
    this.batch = CHAT_SOURCE_RENDER_BATCH;
    this.clearSelection();
    this.renderRows();
  }

  private changeSort(column: ChatSourceColumn): void {
    this.direction =
      this.column === column && this.direction === "ascending" ? "descending" : "ascending";
    this.column = column;
    this.renderRows();
  }

  private renderRows(): void {
    const { body } = this.table;
    const active = body.ownerDocument.activeElement as HTMLElement | null;
    const detailsFocus = this.details?.panel.contains(active);
    const query = this.filters.search.value.trim().toLowerCase();
    const { counts, rows } = selectSourceRows(this.rows, this.filter, query, this.highlights);
    this.matches = sortChatSources(rows, this.column, this.direction);
    this.filters.update(counts, this.filter, this.column, this.direction, this.locked());
    this.table.sort(this.column, this.direction);
    this.table.scroll.hidden = this.rows.length === 0;
    this.rowControls.clear();
    body.empty();
    this.renderMoreRows();
    this.renderDetails();
    if (detailsFocus && active?.isConnected) active.focus();
    if (!this.rows.length && !this.loading && !this.empty.textContent) {
      this.empty.setText(this.t("chat.sources.empty"));
    } else if (this.rows.length) {
      this.empty.setText(
        this.matches.length || this.searching ? "" : this.t("chat.sources.noMatches"),
      );
    }
    if (!this.busy) {
      const status = this.loading
        ? "loadingIndex"
        : this.searching
          ? "searching"
          : this.wordsOnly
            ? "searchWordsOnly"
            : undefined;
      this.status.setText(status ? this.t(`chat.sources.${status}`) : "");
    }
    this.renderControls();
  }

  private renderMoreRows(): void {
    const { body } = this.table;
    const pinned = this.matches.find(
      ({ key }, index) => key === this.expanded && index >= this.batch,
    );
    const visible = this.matches.slice(0, this.batch);
    if (pinned) visible.push(pinned);
    const expandedIndex = visible.findIndex(({ key }) => key === this.expanded);
    const expandedNode = this.expanded && this.rowControls.get(this.expanded)?.tr;
    for (const [index, row] of visible.entries()) {
      if (this.rowControls.has(row.key)) continue;
      const control = renderSourceRow(body, row, this.t, {
        select: (current) => this.toggleSelection(current),
        toggle: (current) => this.toggleDetails(current),
      });
      if (expandedNode && index < expandedIndex) expandedNode.before(control.tr);
      this.rowControls.set(row.key, control);
      const hits = row.page && this.highlights.get(row.page.evidenceId);
      if (hits?.length) renderSearchPassages(sourceRowPanel(control.tr, "passages"), hits, this.t);
    }
    this.loadMore.hidden = this.rowControls.size >= this.matches.length;
    this.shown.setText(
      this.rows.length
        ? this.t("chat.sources.shown", {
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
      this.renderRows();
      (this.rowControls.get(row.key)?.toggle ?? this.loadMore).focus();
      return;
    }
    this.renderDetails();
    this.renderControls();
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
      const buttons = renderIndexedSourceDetails(
        panel,
        row,
        this.options.pages,
        this.t,
        {
          ...this.options,
          targetRevisionId: this.focusTarget ? this.options.targetRevisionId : undefined,
          read: (current) => this.readAgain([current]),
          remove: (current) => this.removePages([current]),
        },
        Boolean(this.options.reader),
      );
      this.details = { key: row.key, panel, buttons };
    } else {
      const detailRow = this.details.panel.parentElement;
      if (detailRow && detailRow.previousElementSibling !== control.tr) control.tr.after(detailRow);
    }
  }

  private renderControls(): void {
    const locked = this.locked() || this.searching;
    const picked = this.selectedRows();
    const selectable = this.matches.filter(({ kind }) => kind === "web").length;
    this.table.selectAll.checked = selectable > 0 && picked.length === selectable;
    this.table.selectAll.indeterminate = picked.length > 0 && picked.length < selectable;
    this.table.selectAll.disabled = locked || selectable === 0;
    for (const [key, { checkbox }] of this.rowControls) {
      if (!checkbox) continue;
      checkbox.checked = this.selection.has(key);
      checkbox.disabled = locked;
    }
    for (const button of this.details?.buttons ?? []) button.disabled = locked;
    this.selectedBar.update(picked, locked, Boolean(this.options.reader));
    this.header.update(this.usage.pages, this.usage.bytes, this.usage.pending, locked);
  }

  private selectedRows(): ChatSourceRow[] {
    return this.matches.filter(({ key }) => this.selection.has(key));
  }

  private toggleSelection(row: ChatSourceRow): void {
    if (this.locked() || this.searching) return;
    if (this.selection.has(row.key)) this.selection.delete(row.key);
    else this.selection.add(row.key);
    this.confirmation.empty();
    this.renderControls();
  }

  private selectAll(): void {
    if (this.locked() || this.searching) return;
    const keys = this.matches.filter(({ kind }) => kind === "web").map(({ key }) => key);
    this.selection = this.selection.size === keys.length ? new Set() : new Set(keys);
    this.confirmation.empty();
    this.renderControls();
  }

  private clearSelection(): void {
    this.selection.clear();
    this.confirmation.empty();
    this.renderControls();
  }

  private askClear(): void {
    this.confirm(tClear(this.t, this.usage.pages), this.header.clear, () =>
      this.runAction(() => this.options.pages.clear()),
    );
  }

  private askRemoveSelection(): void {
    const picked = this.selectedRows().filter(({ page }) => page);
    if (!picked.length) return;
    this.confirm(
      this.t("chat.sources.confirmSelection", { count: picked.length.toLocaleString() }),
      this.selectedBar.remove,
      () => this.removePages(picked),
    );
  }

  private confirm(text: string, trigger: HTMLButtonElement, action: () => void): void {
    if (this.locked() || this.searching) return;
    this.confirmation.empty();
    renderRemovalConfirmation(this.confirmation, this.t, text, action, () => {
      this.confirmation.empty();
      trigger.focus();
    });
  }

  private removePages(rows: readonly ChatSourceRow[]): void {
    this.runAction(async () => {
      const removals = rows.flatMap(({ page }) =>
        page ? [this.options.pages.remove(page.evidenceId)] : [],
      );
      const failed = (await Promise.allSettled(removals)).find(
        (result) => result.status === "rejected",
      );
      if (failed) throw failed.reason;
    });
  }

  private readAgain(rows: readonly ChatSourceRow[]): void {
    const { reader } = this.options;
    if (!reader || !rows.length) return;
    this.runAction(async (signal) => {
      const progress = (done: number) =>
        this.status.setText(
          this.t("chat.sources.readProgress", {
            done: done.toLocaleString(),
            total: rows.length.toLocaleString(),
          }),
        );
      progress(0);
      const { failed } = await reader.readAgain(
        rows.map(({ address }) => address),
        signal,
        progress,
      );
      if (failed && !signal.aborted)
        new Notice(this.t("chat.sources.readFailed", { count: failed.toLocaleString() }));
    });
  }

  private runAction(action: (signal: AbortSignal) => Promise<void>): void {
    if (this.locked() || this.searching) return;
    this.busy = true;
    this.confirmation.empty();
    this.filters.search.disabled = true;
    this.renderControls();
    const signal = this.lifetime.signal;
    void (async () => {
      try {
        await action(signal);
      } catch (error) {
        if (signal.aborted) return;
        this.options.logError?.(error);
        new Notice(this.t("chat.sources.indexError"));
      }
      if (signal.aborted) return;
      this.selection.clear();
      this.loading = true;
      this.busy = false;
      await this.refresh();
      if (!signal.aborted)
        (
          (this.expanded && this.rowControls.get(this.expanded)?.toggle) ||
          this.filters.search
        ).focus();
    })();
  }

  private locked(): boolean {
    return this.loading || this.busy || this.lifetime.signal.aborted;
  }
}

function tClear(t: Translate, count: number): string {
  return count === 0
    ? t("chat.sources.confirmClearPending")
    : t("chat.sources.confirmClear", { count: count.toLocaleString() });
}
