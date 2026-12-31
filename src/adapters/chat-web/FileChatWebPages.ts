import type {
  ChatWebDownload,
  ChatWebEmbedOptions,
  ChatWebJobPage,
  ChatWebPageSaveOptions,
  ChatWebPages,
  ChatWebSearchOptions,
  ChatWebSearchResult,
  FileSystemPort,
} from "@application/ports";
import {
  matchesPruneCandidate,
  type ChatWebPageInput,
  type ChatWebPageRecord,
} from "@core/chat/chatWebPage";
import { MAX_STORED_PAGE_CHARS } from "@core/web";
import { resolveInsideVaultFolder, type ConcurrencyLimiter } from "@shared";
import { ChatWebPageCitations } from "./ChatWebPageCitations";
import { ChatWebPageEmbedder } from "./ChatWebPageEmbedder";
import { ChatWebFileTransaction, type ChatWebTransactionQueue } from "./ChatWebFileTransaction";
import { copyChatWebFolderInTransaction, type CopyHooks } from "./ChatWebFolderCopy";
import { ChatWebPageFiles, type InvalidManifestPolicy } from "./ChatWebPageFiles";
import { failedChatWebPage, prepareChatWebPage } from "./chatWebPageRecords";
import {
  abortChatWebPageReads,
  ChatWebPageJobs,
  hasChatWebPageReads,
  linkChatWebAbort,
} from "./ChatWebPageJobs";
import { ChatWebPageQuota } from "./ChatWebPageQuota";
import { ChatWebPageSearch } from "./ChatWebPageSearch";
import { ChatWebPageVectors, type ChatWebEmbedding } from "./ChatWebPageVectors";
import { ChatWebPageWriter, type ChatWebWriteRun } from "./ChatWebPageWriter";

export interface FileChatWebPageOptions {
  fileSystem: FileSystemPort;
  embedding: () => ChatWebEmbedding | null;
  mcpEmbedAllowed: (serverId: string) => boolean;
  limits: { maxPageChars: number; maxBytes: number };
  now: () => Date;
  onWarning: (error: unknown) => void;
}

export class FileChatWebPages implements ChatWebPages {
  private readonly transaction: ChatWebFileTransaction;
  private readonly files: ChatWebPageFiles;
  private readonly vectors: ChatWebPageVectors;
  private readonly searchIndex: ChatWebPageSearch;
  private readonly citations: ChatWebPageCitations;
  private readonly quota: ChatWebPageQuota;
  private readonly embedder: ChatWebPageEmbedder;
  private readonly writer: ChatWebPageWriter;
  private vectorGeneration = 0;
  private readonly jobs = new ChatWebPageJobs();
  private controller = new AbortController();
  private closed = false;

  constructor(
    private readonly options: FileChatWebPageOptions,
    private readonly folder: string,
    backgroundEmbeddings: ConcurrencyLimiter,
    queue: ChatWebTransactionQueue,
    loadCitations?: () => Promise<readonly string[]>,
    touchCaches?: () => void,
    private readonly written?: (bytes: number) => Promise<void>,
  ) {
    this.transaction = new ChatWebFileTransaction(
      options.fileSystem,
      folder,
      options.onWarning,
      () => {
        if (!this.closed) touchCaches?.();
      },
      queue,
    );
    this.files = new ChatWebPageFiles(
      this.transaction.files,
      folder,
      MAX_STORED_PAGE_CHARS,
      options.onWarning,
      () => {
        this.vectors.forget();
        this.vectorGeneration += 1;
        this.searchIndex.reset();
      },
    );
    this.citations = new ChatWebPageCitations(this.files, loadCitations);
    this.vectors = new ChatWebPageVectors(
      this.transaction.files,
      resolveInsideVaultFolder(folder, "vectors"),
      options.now,
      () => this.resetIndexedRecords(),
    );
    this.quota = new ChatWebPageQuota(this.files, this.vectors, this.citations, options.limits);
    this.writer = new ChatWebPageWriter({
      transaction: this.transaction,
      files: this.files,
      vectors: this.vectors,
      citations: this.citations,
      quota: this.quota,
      jobs: this.jobs,
      background: () => this.background,
      forgetPage: (evidenceId) => this.searchIndex.forgetPage(evidenceId),
      onWarning: options.onWarning,
    });
    this.embedder = new ChatWebPageEmbedder({
      files: this.files,
      vectors: this.vectors,
      jobs: this.jobs,
      limiter: backgroundEmbeddings,
      background: () => this.background,
      generation: () => this.vectorGeneration,
      isCurrentModel: (model) => this.currentEmbeddingModel(model),
      mcpEmbedAllowed: (serverId) => options.mcpEmbedAllowed(serverId),
      write: (run, signal) => this.write(run, signal),
      enforceQuota: async (page, write) => {
        const fits = await this.quota.evict(page.evidenceId, write.removed);
        if (!fits && !this.citations.record(page).cited) write.declined = true;
      },
      onWarning: options.onWarning,
    });
    this.searchIndex = new ChatWebPageSearch(
      this.files,
      ({ evidenceId, url, finalUrl }, config, allowed, signal) =>
        this.embedder.start(
          evidenceId,
          config,
          signal,
          { url, finalUrl, background: true },
          allowed,
        ),
      options.onWarning,
    );
  }

  get maxPageChars(): number {
    return this.options.limits.maxPageChars;
  }

  get background(): AbortSignal {
    return this.controller.signal;
  }

  save(
    input: ChatWebPageInput,
    signal?: AbortSignal,
    options?: ChatWebPageSaveOptions,
  ): Promise<ChatWebPageRecord | undefined> {
    const deliberate = options?.deliberate === true || input.status === "read";
    return this.write(async (pages, write) => {
      const id = input.evidenceId;
      if (!deliberate && this.files.isRemoved(id)) return;
      const original = pages.get(id);
      const existing = original && this.citations.record(original);
      const cited =
        existing?.cited === true || options?.cited === true || this.citations.has(id, deliberate);
      if (
        existing &&
        existing.state !== "failed" &&
        !existing.origin &&
        (input.origin || (!deliberate && (existing.status === "read" || existing.cited)))
      ) {
        if (!cited || original?.cited) return structuredClone(existing);
        const kept = { ...existing, cited: true };
        await this.files.update([kept]);
        write.cite = id;
        return structuredClone(kept);
      }
      const { page, bytes, digest, sameVersion } = prepareChatWebPage(input, existing, {
        maxChars: this.maxPageChars,
        now: this.options.now(),
        previousDigest: this.files.digestOf(id),
        cited,
      });
      if (!sameVersion) {
        write.changed = id;
        const job = this.jobs.embeddings.get(id);
        if (job?.hasReadText) write.staleEmbedding = { id, job };
        if (existing?.state === "indexed") await this.vectors.remove(existing);
      }
      await this.files.save(page, bytes, digest, deliberate);
      if (cited) write.cite = id;
      if (!(await this.quota.evict(id, write.removed)) && !this.citations.record(page).cited) {
        write.declined = true;
        this.options.onWarning(
          new Error("The chat web index quota does not allow saving this page."),
        );
        return undefined;
      }
      return structuredClone(page);
    }, signal).catch((error: unknown) => {
      if (!signal?.aborted) this.options.onWarning(error);
      return undefined;
    });
  }

  async embed(
    evidenceId: string,
    signal?: AbortSignal,
    options?: ChatWebEmbedOptions,
  ): Promise<void> {
    if (this.background.aborted || signal?.aborted) return;
    try {
      const config = this.options.embedding();
      if (config) await this.embedder.start(evidenceId, { ...config }, signal, options);
    } catch (error) {
      this.options.onWarning(error);
    }
  }

  expect(job: Promise<void>, page?: ChatWebJobPage): void {
    if (!this.closed) this.jobs.expect(job, page);
  }

  track(evidenceId: string, download: ChatWebDownload): void {
    if (!this.closed && !this.jobs.downloads.has(evidenceId)) {
      this.jobs.watch(this.jobs.downloads, evidenceId, download, download);
    }
  }

  pending(evidenceId: string): ChatWebDownload | undefined {
    return this.jobs.downloads.get(evidenceId);
  }

  settle(options: Parameters<ChatWebPages["settle"]>[0]): Promise<{ pending: number }> {
    return this.jobs.settle(options);
  }

  async recordFailure(
    input: Parameters<ChatWebPages["recordFailure"]>[0],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.write(async (pages, write) => {
      const existing = pages.get(input.evidenceId);
      if (this.files.isRemoved(input.evidenceId) || (existing && existing.state !== "failed"))
        return;
      const { evidenceId } = input;
      const failed = failedChatWebPage(input, existing, {
        now: this.options.now(),
        cited: existing?.cited === true || this.citations.has(evidenceId),
      });
      await this.files.update([failed]);
      if (!failed.cited && !(await this.quota.fits())) write.declined = true;
    }, signal).catch((error: unknown) => {
      if (!signal?.aborted) this.options.onWarning(error);
    });
  }

  get(evidenceId: string): Promise<ChatWebPageRecord | undefined> {
    return this.transaction.enqueue(async () => {
      await this.citations.reconcile().catch(this.options.onWarning);
      const page = (await this.files.load(true)).get(evidenceId);
      return page && structuredClone(this.citations.record(page));
    });
  }

  text(evidenceId: string): Promise<string | undefined> {
    return this.transaction.enqueue(() => this.files.text(evidenceId));
  }

  list(): Promise<ChatWebPageRecord[]> {
    return this.transaction.enqueue(async () => {
      await this.citations.reconcile().catch(this.options.onWarning);
      return structuredClone(
        [...(await this.files.load(true)).values()].map((page) => this.citations.record(page)),
      );
    });
  }

  async search(query: string, options: ChatWebSearchOptions): Promise<ChatWebSearchResult> {
    const linked = linkChatWebAbort(this.background, options.signal);
    try {
      const config = this.options.embedding();
      return await this.searchIndex.search(query, options, config && { ...config }, linked.signal, {
        prepare: (model) =>
          this.write(async () => {
            if (this.currentEmbeddingModel(model) && (await this.vectors.existing(model))) {
              return this.vectorGeneration;
            }
            return undefined;
          }, linked.signal),
        query: (model, embedding, generation) =>
          this.write(
            async () =>
              this.currentEmbeddingModel(model) && generation === this.vectorGeneration
                ? this.vectors.query(model, embedding)
                : [],
            linked.signal,
          ),
        read: (run) => this.transaction.enqueue(async () => run(await this.files.load(true))),
        currentModel: (model) => this.currentEmbeddingModel(model),
      });
    } finally {
      linked.dispose();
    }
  }

  async markRead(evidenceId: string, signal?: AbortSignal): Promise<void> {
    await this.mark([evidenceId], { status: "read" }, signal).catch(this.options.onWarning);
  }

  async markUsed(evidenceId: string, signal?: AbortSignal): Promise<void> {
    await this.mark([evidenceId], {}, signal).catch(this.options.onWarning);
  }

  async markCited(evidenceIds: readonly string[]): Promise<void> {
    if (this.closed) return;
    this.citations.add(evidenceIds);
    this.quota.interrupt(evidenceIds);
    await this.mark(evidenceIds, { cited: true });
  }

  async remove(evidenceId: string): Promise<void> {
    const removal = this.write(async (pages, write) => {
      const page = pages.get(evidenceId);
      if (page?.state === "indexed") await this.vectors.remove(page);
      await this.files.remove(evidenceId, true);
      write.removed.add(evidenceId);
    });
    this.jobs.downloads.delete(evidenceId);
    abortChatWebPageReads(this, evidenceId);
    await removal;
  }

  async pruneUnchanged(candidates: readonly ChatWebPageRecord[]): Promise<number> {
    const removed = await this.writer.write(
      async (pages, write) => {
        for (const candidate of candidates) {
          const { evidenceId } = candidate;
          const page = pages.get(evidenceId);
          if (
            !page ||
            write.removed.has(evidenceId) ||
            this.citations.has(evidenceId) ||
            this.jobs.downloads.has(evidenceId) ||
            hasChatWebPageReads(this, evidenceId) ||
            !matchesPruneCandidate(page, candidate)
          )
            continue;

          this.quota.guardRemoval(evidenceId);
          if (page.state === "indexed") await this.vectors.remove(page);
          await this.files.remove(evidenceId, true);
          write.removed.add(evidenceId);
        }
        return write.removed.size;
      },
      undefined,
      undefined,
      "reject",
    );
    return removed ?? 0;
  }

  clear(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.controller.abort();
    this.controller = new AbortController();
    this.jobs.clear();
    return this.transaction.enqueue(async () => {
      await this.citations.reconcile(true).catch(this.options.onWarning);
      const cited = this.citations.ids();
      await this.files.wipe(cited);
      this.vectorGeneration += 1;
      this.vectors.forget();
      this.searchIndex.reset();
      for (const id of cited) this.citations.delete(id);
    }, "clear");
  }

  lastUse(): Promise<string | undefined> {
    return this.transaction.enqueue(() => this.quota.lastUse());
  }

  /** Evicts uncited pages for the total limit unless this chat is downloading or embedding. */
  async release(bytes: number): Promise<number | undefined> {
    let size: number | undefined;
    await this.write(
      async (_pages, write) => {
        if (this.jobs.busy || hasChatWebPageReads(this)) return;
        await this.quota.release(bytes, write.removed);
      },
      undefined,
      async (bytes) => {
        size = bytes;
      },
      "skip",
    );
    return size;
  }

  delete(copySettled?: Promise<void>, invalidatePeers?: () => void): Promise<void> {
    this.close();
    return this.transaction.enqueue(async () => {
      await copySettled?.catch(() => undefined);
      await this.clearFiles();
      invalidatePeers?.();
    }, "clear");
  }

  copyFilesTo(target: string, destination?: FileChatWebPages, hooks?: CopyHooks): Promise<number> {
    return copyChatWebFolderInTransaction(
      this.transaction,
      this.options.fileSystem,
      this.folder,
      target,
      destination?.transaction,
      { ...hooks, onWarning: this.options.onWarning },
    );
  }

  close(): void {
    this.closed = true;
    this.controller.abort();
    this.jobs.clear();
    this.citations.clear();
    this.searchIndex.reset();
    this.releaseCaches();
  }

  size(): Promise<number> {
    return this.transaction.enqueue(() => this.quota.size());
  }

  private currentEmbeddingModel(model: string): boolean {
    return this.options.embedding()?.key === model;
  }

  private async resetIndexedRecords(): Promise<void> {
    const indexed = [...(await this.files.load()).values()].filter(
      (page) => page.state === "indexed",
    );
    if (indexed.length) {
      this.vectorGeneration += 1;
      await this.files.update(indexed.map((page) => ({ ...page, state: "words-only", chunks: 0 })));
      this.searchIndex.reset();
    }
  }

  private async mark(
    evidenceIds: readonly string[],
    update: Partial<Pick<ChatWebPageRecord, "status" | "cited">>,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.write(async (pages) => {
      const usedAt = this.options.now().toISOString();
      const records = evidenceIds.flatMap((id) => {
        const page = pages.get(id);
        return page && !this.files.isRemoved(id) ? [{ ...page, ...update, usedAt }] : [];
      });
      if (records.length) await this.files.update(records);
      return records;
    }, signal).then((records) => {
      if (update.cited)
        for (const record of records ?? []) this.citations.delete(record.evidenceId);
    });
  }

  private async clearFiles(): Promise<void> {
    await this.files.clear();
    this.vectors.forget();
    this.searchIndex.reset();
    this.citations.clear();
  }

  releaseCaches(shouldRelease: () => boolean = () => true): void {
    void this.transaction
      .enqueue(() => {
        if (shouldRelease()) this.forgetCaches();
      }, "clear")
      .catch(this.options.onWarning);
  }

  invalidateStorage(): void {
    this.forgetCaches();
    this.files.forgetManifestPresence();
    this.vectorGeneration += 1;
    this.searchIndex.reset();
  }

  private forgetCaches(): void {
    this.files.forget();
    this.vectors.forget();
    this.searchIndex.releaseCache();
    this.citations.forgetDurable();
  }

  private write<T>(
    run: ChatWebWriteRun<T>,
    signal?: AbortSignal,
    written = this.written,
    invalidManifest?: InvalidManifestPolicy,
  ): Promise<T | undefined> {
    return this.writer.write(run, signal, written, invalidManifest);
  }
}
