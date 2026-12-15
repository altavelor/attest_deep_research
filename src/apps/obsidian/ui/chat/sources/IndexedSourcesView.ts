import { Notice } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { WEB_INDEX_CHAT_LIMIT_MB } from "@adapters/settings";
import type { ChatWebPages } from "@application/ports";
import { joinChatSources, type ChatSourceRow } from "@core/chat/chatSourceRows";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import type { ChatPageReader } from "./ChatPageReader";
import type { ChatSourcesStatus } from "./chatSourcesStatus";
import { renderSourceTabs, type SourceTab } from "./indexedSourcesControls";
import type { RevisionActions } from "./registrySourceDetails";
import { VaultSourcesTab } from "./VaultSourcesTab";
import { WebSourcesTab, type WebSourcesUsage } from "./WebSourcesTab";

interface IndexedSourcesOptions extends RevisionActions {
  pages: ChatWebPages;
  status(): ChatSourcesStatus;
  reader?: Pick<ChatPageReader, "readAgain">;
  limitMb?: number;
  modifiedAt?(path: string): number | undefined;
  logError?: (error: unknown) => void;
}

interface ReadPages {
  records: ChatWebPageRecord[];
  processing: ReadonlySet<string>;
}

/** A chat's sources on two tabs, web and vault, loaded together from its pages and registry. */
export class IndexedSourcesView {
  private readonly lifetime = new AbortController();
  private loading = true;
  private active: SourceTab;
  private focusTarget = true;
  private usage: WebSourcesUsage = { records: 0, stored: 0, bytes: 0, pending: 0 };

  private readonly tabs;
  private readonly web: WebSourcesTab;
  private readonly vault: VaultSourcesTab;

  constructor(
    container: HTMLElement,
    private readonly registry: ConversationSourceRegistry,
    private readonly t: Translate,
    private readonly options: IndexedSourcesOptions,
  ) {
    container.createEl("h2", { text: t("chat.sources.indexTitle") });
    this.tabs = renderSourceTabs(container, t, (tab) => this.show(tab));
    const revisions = (): RevisionActions => ({
      onNavigateMessage: options.onNavigateMessage,
      onOpenChunk: options.onOpenChunk,
      targetRevisionId: this.focusTarget ? options.targetRevisionId : undefined,
    });
    this.web = new WebSourcesTab(this.tabs.panels.web, t, {
      revisions,
      pages: options.pages,
      ...(options.reader ? { reader: options.reader } : {}),
      limitMb: options.limitMb ?? WEB_INDEX_CHAT_LIMIT_MB.fallback,
      signal: this.lifetime.signal,
      loading: () => this.loading,
      reload: () => this.reload(),
      ...(options.logError ? { logError: options.logError } : {}),
    });
    this.vault = new VaultSourcesTab(this.tabs.panels.vault, t, {
      revisions,
      pages: options.pages,
      loading: () => this.loading,
    });
    const target = registry.sources.find((source) =>
      source.revisions.some(({ id }) => id === options.targetRevisionId),
    );
    this.active = target && target.identity.kind !== "web" ? "vault" : "web";
    this.tabs.select(this.active);
    this.refreshStatus();
    this.web.render();
    this.vault.render();
    void this.refresh();
  }

  /** Redraws both status lines after a change of the chat's mode or of the settings. */
  refreshStatus(): void {
    const { web, vault } = this.options.status();
    this.web.setStatus(web);
    this.vault.setStatus(vault);
  }

  close(): void {
    this.lifetime.abort();
    this.web.close();
  }

  private show(tab: SourceTab): void {
    if (tab === this.active) return;
    this.tabOf(this.active).leave();
    this.active = tab;
    this.tabs.select(tab);
  }

  private tabOf(tab: SourceTab): WebSourcesTab | VaultSourcesTab {
    return tab === "web" ? this.web : this.vault;
  }

  private reload(): Promise<void> {
    this.loading = true;
    return this.refresh();
  }

  private async refresh(): Promise<void> {
    const { signal } = this.lifetime;
    let read: ReadPages = { records: [], processing: new Set() };
    let failure: string | undefined;
    try {
      read = await this.readPages(signal);
    } catch (error) {
      if (signal.aborted) return;
      this.options.logError?.(error);
      failure = this.t("chat.sources.indexError");
      new Notice(failure);
    }
    if (signal.aborted) return;
    await this.showRows(joinChatSources(this.registry, read.records, read.processing), failure);
  }

  private async readPages(signal: AbortSignal): Promise<ReadPages> {
    const { pages } = this.options;
    const [records, bytes, { pending }] = await Promise.all([
      pages.list(),
      pages.size(),
      pages.settle({ timeoutMs: 0, signal }),
    ]);
    const processing = await Promise.all(
      records
        .filter(({ state }) => state === "words-only")
        .map(async ({ evidenceId }) => {
          const job = await pages.settle({ timeoutMs: 0, evidenceIds: [evidenceId], signal });
          return job.pending > 0 ? [evidenceId] : [];
        }),
    );
    this.usage = {
      records: records.length,
      stored: records.filter(({ state }) => state !== "failed").length,
      bytes,
      pending,
    };
    return { records, processing: new Set(processing.flat()) };
  }

  private async showRows(rows: readonly ChatSourceRow[], failure?: string): Promise<void> {
    const { signal } = this.lifetime;
    const web = rows.filter(({ kind }) => kind === "web");
    const vault = rows
      .filter(({ kind }) => kind !== "web")
      .map((row) => ({ ...row, modifiedAt: this.options.modifiedAt?.(row.address) }));
    this.loading = false;
    this.tabs.counts({ web: web.length, vault: vault.length });
    const target = this.focusTarget ? this.options.targetRevisionId : undefined;
    const searched = this.web.setRows(web, this.usage, failure);
    this.vault.setRows(vault);
    if (target) {
      this.tabOf(this.active).expandRevision(target);
      this.tabOf(this.active).render();
    }
    await searched;
    if (signal.aborted) return;
    if (target) this.tabOf(this.active).focusExpanded();
    this.focusTarget = false;
  }
}
