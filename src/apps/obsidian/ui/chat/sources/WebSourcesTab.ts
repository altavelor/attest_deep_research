import { Notice } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { ChatWebPages } from "@application/ports";
import {
  WEB_SOURCE_COLUMNS,
  WEB_SOURCE_FILTERS,
  type ChatSourceRow,
} from "@core/chat/chatSourceRows";
import type { WebIndexStatus } from "@core/chat/webIndexStatus";
import type { ChatPageReader } from "./ChatPageReader";
import { webIndexStatusLine } from "./chatSourcesStatus";
import type { RevisionActions } from "./registrySourceDetails";
import {
  renderRemovalConfirmation,
  renderSelectionBar,
  renderWebHeader,
} from "./indexedSourcesControls";
import { renderIndexedSourceDetails } from "./indexedSourceDetails";
import { groupPassages, MAX_PASSAGES } from "./indexedSourceSearch";
import { SourceList } from "./SourceList";

const SEARCH_DEBOUNCE_MS = 150;

export interface WebSourcesUsage {
  records: number;
  stored: number;
  bytes: number;
  pending: number;
}

interface WebSourcesTabOptions {
  revisions(): RevisionActions;
  pages: ChatWebPages;
  reader?: Pick<ChatPageReader, "readAgain">;
  limitMb: number;
  signal: AbortSignal;
  loading(): boolean;
  reload(): Promise<void>;
  logError?(error: unknown): void;
}

/** The web sources of a chat: what the web index holds, page search, loading and removal. */
export class WebSourcesTab {
  private busy = false;
  private search?: AbortController;
  private searchTimer?: number;
  private webIndex?: WebIndexStatus["kind"];
  private usage: WebSourcesUsage = { records: 0, stored: 0, bytes: 0, pending: 0 };
  private readonly selection = new Set<string>();

  private readonly header;
  private readonly list: SourceList;
  private selectedBar!: ReturnType<typeof renderSelectionBar>;
  private confirmation!: HTMLElement;

  constructor(
    container: HTMLElement,
    private readonly t: Translate,
    private readonly options: WebSourcesTabOptions,
  ) {
    this.header = renderWebHeader(container, t, options.limitMb, () => this.askClear());
    this.list = new SourceList(container, {
      t,
      columns: WEB_SOURCE_COLUMNS,
      filters: WEB_SOURCE_FILTERS,
      searchLabel: t("chat.sources.indexSearch"),
      emptyText: t("chat.sources.emptyWeb"),
      loading: () => options.loading(),
      locked: () => this.locked(),
      busy: () => this.busy,
      searchInput: () => this.scheduleSearch(),
      details: (panel, row) => this.renderDetails(panel, row),
      filterChanged: () => this.clearSelection(),
      renderActions: (actions) => this.renderActions(actions),
      selection: { toggle: (row) => this.toggleSelection(row), all: () => this.selectAll() },
      rendered: () => this.renderControls(),
    });
  }

  setStatus(status: WebIndexStatus): void {
    const loadedBefore = this.canLoad();
    this.webIndex = status.kind;
    this.header.status(webIndexStatusLine(status, this.t));
    if (loadedBefore === this.canLoad()) return;
    this.list.redrawDetails();
    this.renderControls();
  }

  setRows(rows: ChatSourceRow[], usage: WebSourcesUsage, failure?: string): Promise<void> {
    this.usage = usage;
    this.list.failure = failure;
    this.list.setRows(rows);
    return this.searchNow();
  }

  render(): void {
    this.list.render();
  }

  expandRevision(revisionId: string): void {
    this.list.expandRevision(revisionId);
  }

  focusExpanded(): void {
    this.list.focusExpanded();
  }

  leave(): void {
    this.cancelSearch();
    this.list.searching = false;
    this.clearSelection();
    this.list.leave();
  }

  close(): void {
    this.cancelSearch();
  }

  private renderActions(container: HTMLElement): void {
    this.selectedBar = renderSelectionBar(container, this.t, {
      read: () => this.readAgain(this.selectedRows()),
      remove: () => this.askRemoveSelection(),
      clear: () => {
        this.clearSelection();
        this.list.searchBox.focus();
      },
    });
    this.confirmation = container.createDiv();
  }

  private renderDetails(panel: HTMLElement, row: ChatSourceRow): HTMLButtonElement[] {
    return renderIndexedSourceDetails(
      panel,
      row,
      this.options.pages,
      this.t,
      {
        ...this.options.revisions(),
        read: (current) => this.readAgain([current]),
        remove: (current) => this.removePages([current]),
      },
      this.canLoad(),
    );
  }

  private canLoad(): boolean {
    return Boolean(this.options.reader) && this.webIndex !== "off";
  }

  private scheduleSearch(): void {
    if (this.locked()) return;
    this.cancelSearch();
    this.clearSelection();
    this.list.searching = true;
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
    const { list } = this;
    const { query } = list;
    list.highlights = new Map();
    list.wordsOnly = false;
    list.searching = query.length >= 3 && this.usage.records > 0;
    list.render();
    if (!list.searching) return;
    const search = (this.search = new AbortController());
    try {
      const { hits, matches } = await this.options.pages.search(query, {
        limit: MAX_PASSAGES,
        signal: search.signal,
      });
      if (search.signal.aborted) return;
      list.highlights = groupPassages(hits);
      list.wordsOnly = matches === "words";
    } catch (error) {
      if (search.signal.aborted) return;
      this.options.logError?.(error);
      new Notice(this.t("chat.sources.indexError"));
    }
    if (search.signal.aborted) return;
    this.search = undefined;
    list.searching = false;
    list.render();
  }

  private renderControls(): void {
    const locked = this.locked() || this.list.searching;
    this.list.updateSelection(this.selection, locked);
    this.selectedBar.update(this.selectedRows(), locked, this.canLoad());
    const { records, stored, bytes, pending } = this.usage;
    this.header.update(stored, bytes, pending, {
      locked,
      clearable: records > 0 || pending > 0,
    });
  }

  private selectedRows(): ChatSourceRow[] {
    return this.list.visible.filter(({ key }) => this.selection.has(key));
  }

  private toggleSelection(row: ChatSourceRow): void {
    if (this.locked() || this.list.searching) return;
    if (this.selection.has(row.key)) this.selection.delete(row.key);
    else this.selection.add(row.key);
    this.confirmation.empty();
    this.renderControls();
  }

  private selectAll(): void {
    if (this.locked() || this.list.searching) return;
    const keys = this.list.visible.map(({ key }) => key);
    const all = this.selection.size === keys.length;
    this.selection.clear();
    if (!all) for (const key of keys) this.selection.add(key);
    this.confirmation.empty();
    this.renderControls();
  }

  private clearSelection(): void {
    this.selection.clear();
    this.confirmation.empty();
    this.renderControls();
  }

  private askClear(): void {
    const count = this.usage.stored || this.usage.records;
    const text = count
      ? this.t("chat.sources.confirmClear", { count: count.toLocaleString() })
      : this.t("chat.sources.confirmClearPending");
    this.confirm(text, this.header.clear, () => this.runAction(() => this.options.pages.clear()));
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
    if (this.locked() || this.list.searching) return;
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

  private readAgain(selected: readonly ChatSourceRow[]): void {
    const { reader } = this.options;
    const rows = selected.filter(({ mcp }) => !mcp);
    if (!reader || !this.canLoad() || !rows.length) return;
    this.runAction(async (signal) => {
      const progress = (done: number) =>
        this.list.setStatus(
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
    if (this.locked() || this.list.searching) return;
    this.busy = true;
    this.confirmation.empty();
    this.list.searchBox.disabled = true;
    this.renderControls();
    const { signal } = this.options;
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
      this.busy = false;
      await this.options.reload();
      if (!signal.aborted) this.list.restoreFocus();
    })();
  }

  private locked(): boolean {
    return this.options.loading() || this.busy || this.options.signal.aborted;
  }
}
