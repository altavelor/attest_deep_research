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
import type { ChatWebPageInput, ChatWebPageRecord } from "@core/chat/chatWebPage";
import { MAX_STORED_PAGE_CHARS } from "@core/web";
import { resolveInsideVaultFolder, type ConcurrencyLimiter } from "@shared";
import { ChatWebFileTransaction } from "./ChatWebFileTransaction";
import { ChatWebPageFiles } from "./ChatWebPageFiles";
import {
  abortChatWebPageReads,
  ChatWebPageJobs,
  linkChatWebAbort,
  type ChatWebEmbeddingJob,
} from "./ChatWebPageJobs";
import { ChatWebPageSearch } from "./ChatWebPageSearch";
import { ChatWebPageVectors, embedWebPage, type ChatWebEmbedding } from "./ChatWebPageVectors";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

interface WriteOptions {
  declined?: boolean;
  removed: Set<string>;
  reread?: string;
  staleEmbedding?: { id: string; job: ChatWebEmbeddingJob };
}

export interface FileChatWebPageOptions {
  fileSystem: FileSystemPort;
  embedding: () => ChatWebEmbedding | null;
  limits: { maxPageChars: number; maxBytes: number };
  now: () => Date;
  onWarning: (error: unknown) => void;
}

export class FileChatWebPages implements ChatWebPages {
  private readonly transaction: ChatWebFileTransaction;
  private readonly files: ChatWebPageFiles;
  private readonly vectors: ChatWebPageVectors;
  private readonly searchIndex: ChatWebPageSearch;
  private readonly jobs = new ChatWebPageJobs();
  private readonly removed = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private controller = new AbortController();
  private closed = false;

  constructor(
    private readonly options: FileChatWebPageOptions,
    folder: string,
    private readonly backgroundEmbeddings: ConcurrencyLimiter,
  ) {
    this.transaction = new ChatWebFileTransaction(options.fileSystem, folder, options.onWarning);
    this.files = new ChatWebPageFiles(
      this.transaction.files,
      folder,
      MAX_STORED_PAGE_CHARS,
      options.onWarning,
    );
    this.vectors = new ChatWebPageVectors(
      this.transaction.files,
      resolveInsideVaultFolder(folder, "vectors"),
      options.now,
      () => this.resetIndexedRecords(),
    );
    this.searchIndex = new ChatWebPageSearch(
      this.files,
      ({ evidenceId, url, finalUrl }, config) =>
        this.startEmbedding(evidenceId, config, undefined, { url, finalUrl, background: true }),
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
    return this.write(async (pages, write) => {
      const id = input.evidenceId;
      if (input.status === "found" && this.removed.has(id)) return;
      const existing = pages.get(id);
      if (input.status === "read") write.reread = id;
      if (
        existing &&
        existing.state !== "failed" &&
        !existing.origin &&
        (input.origin ||
          (input.status === "found" && (existing.status === "read" || existing.cited)))
      ) {
        if (!options?.cited || existing.cited) return structuredClone(existing);
        const cited = { ...existing, cited: true };
        await this.files.update([cited]);
        return structuredClone(cited);
      }
      const { text: fullText, ...fields } = input;
      const bytes = encoder.encode(fullText.slice(0, this.maxPageChars));
      const text = decoder.decode(bytes);
      const sameVersion = existing?.version === input.version && existing.url === input.url;
      const now = this.options.now().toISOString();
      const page: ChatWebPageRecord = {
        ...structuredClone(fields),
        status: existing?.status === "read" ? "read" : input.status,
        truncated: input.truncated || text.length < fullText.length,
        state: sameVersion && existing.state === "indexed" ? "indexed" : "words-only",
        chunks: sameVersion ? existing.chunks : 0,
        chars: text.length,
        bytes: bytes.byteLength,
        fetchedAt: now,
        usedAt: now,
        cited: existing?.cited === true || options?.cited === true,
      };
      if (!sameVersion) {
        const job = this.jobs.embeddings.get(id);
        if (job?.hasReadText) write.staleEmbedding = { id, job };
        if (existing?.state === "indexed") await this.vectors.remove(existing);
      }
      await this.files.save(page, bytes);
      if (!(await this.evict(id, write.removed)) && !page.cited) {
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
      if (config) await this.startEmbedding(evidenceId, { ...config }, signal, options);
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
      if (this.removed.has(input.evidenceId) || (existing && existing.state !== "failed")) return;
      const now = this.options.now().toISOString();
      const { evidenceId, url, title, snippet, error } = input;
      const failed: ChatWebPageRecord = {
        evidenceId,
        url,
        title,
        snippet,
        error,
        finalUrl: url,
        contentType: "",
        version: "",
        truncated: false,
        status: existing?.status ?? "found",
        state: "failed",
        chars: 0,
        chunks: 0,
        bytes: 0,
        fetchedAt: now,
        usedAt: now,
        cited: existing?.cited ?? false,
      };
      await this.files.update([failed]);
      if (!(await this.evict(evidenceId, write.removed)) && !failed.cited) write.declined = true;
    }, signal).catch((error: unknown) => {
      if (!signal?.aborted) this.options.onWarning(error);
    });
  }

  get(evidenceId: string): Promise<ChatWebPageRecord | undefined> {
    return this.enqueue(async () => structuredClone((await this.files.load()).get(evidenceId)));
  }

  text(evidenceId: string): Promise<string | undefined> {
    return this.enqueue(() => this.files.text(evidenceId));
  }

  list(): Promise<ChatWebPageRecord[]> {
    return this.enqueue(async () => structuredClone([...(await this.files.load()).values()]));
  }

  async search(query: string, options: ChatWebSearchOptions): Promise<ChatWebSearchResult> {
    const linked = linkChatWebAbort(this.background, options.signal);
    try {
      const config = this.options.embedding();
      return await this.searchIndex.search(query, options, config && { ...config }, linked.signal, {
        prepare: async (model) =>
          Boolean(
            await this.write(
              async () =>
                this.currentEmbeddingModel(model) ? this.vectors.existing(model) : undefined,
              linked.signal,
            ),
          ),
        query: (model, embedding) => this.vectors.query(model, embedding),
        read: (run) => this.enqueue(async () => run(await this.files.load())),
        currentModel: (model) => this.currentEmbeddingModel(model),
      });
    } finally {
      linked.dispose();
    }
  }

  async markRead(evidenceId: string): Promise<void> {
    await this.mark([evidenceId], { status: "read" }).catch(this.options.onWarning);
  }

  async markCited(evidenceIds: readonly string[]): Promise<void> {
    await this.mark(evidenceIds, { cited: true });
  }

  async remove(evidenceId: string): Promise<void> {
    const removal = this.write(async (pages, write) => {
      this.removed.add(evidenceId);
      const page = pages.get(evidenceId);
      if (page?.state === "indexed") await this.vectors.remove(page);
      await this.files.remove(evidenceId);
      write.removed.add(evidenceId);
    });
    this.jobs.downloads.delete(evidenceId);
    abortChatWebPageReads(this, evidenceId);
    await removal;
  }

  clear(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.controller.abort();
    this.controller = new AbortController();
    this.jobs.clear();
    return this.enqueue(() => this.clearFiles(), "clear");
  }

  delete(): Promise<void> {
    this.close();
    return this.enqueue(() => this.clearFiles(), "clear");
  }

  close(): void {
    this.closed = true;
    this.controller.abort();
    this.jobs.clear();
    this.searchIndex.reset();
  }

  size(): Promise<number> {
    return this.enqueue(() => this.measureSize());
  }

  private startEmbedding(
    evidenceId: string,
    config: ChatWebEmbedding,
    signal?: AbortSignal,
    options?: ChatWebEmbedOptions,
  ): Promise<void> {
    const running = this.jobs.embeddings.get(evidenceId);
    if (running?.model === config.model) return running.promise;
    const linked = linkChatWebAbort(this.background, signal);
    const embed = () => this.embedCurrent(evidenceId, config, linked.signal, job);
    const job: ChatWebEmbeddingJob = {
      model: config.model,
      abort: linked.abort,
      promise: Promise.resolve()
        .then(() =>
          options?.background ? this.backgroundEmbeddings.run(embed, linked.signal) : embed(),
        )
        .catch((error: unknown) => {
          if (!linked.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
            this.options.onWarning(error);
          }
        })
        .finally(linked.dispose),
    };
    this.jobs.watch(this.jobs.embeddings, evidenceId, job, job.promise);
    this.jobs.expect(job.promise, options);
    return job.promise;
  }

  private currentEmbeddingModel(model: string): boolean {
    return this.options.embedding()?.model === model;
  }

  private async embedCurrent(
    evidenceId: string,
    config: ChatWebEmbedding,
    signal: AbortSignal,
    job: ChatWebEmbeddingJob,
  ): Promise<void> {
    const isCurrent = () =>
      this.jobs.embeddings.get(evidenceId) === job && this.currentEmbeddingModel(config.model);
    const source = await this.write(async (pages) => {
      if (!isCurrent()) return;
      if (
        !Number.isSafeInteger(config.chunkSize) ||
        config.chunkSize <= 0 ||
        !Number.isSafeInteger(config.batchSize) ||
        config.batchSize <= 0
      ) {
        throw new Error("Invalid chat web page embedding settings.");
      }
      const page = pages.get(evidenceId);
      if (!page || page.state === "failed") return;
      const existing = await this.vectors.existing(config.model);
      if (existing && (await this.files.load()).get(evidenceId)?.state === "indexed") return;
      const text = await this.files.text(evidenceId);
      if (!text) return;
      job.hasReadText = true;
      return { page, text };
    }, signal);
    if (!source || signal.aborted || !isCurrent()) return;
    const chunks = await embedWebPage(source.page, source.text, config, signal);
    if (!chunks.length || signal.aborted) return;
    await this.write(async (pages, write) => {
      const page = pages.get(evidenceId);
      if (
        signal.aborted ||
        !page ||
        page.version !== source.page.version ||
        page.url !== source.page.url ||
        !isCurrent()
      )
        return;
      await this.vectors.write(page, chunks, {
        embeddingModel: config.model,
        embeddingDimensions: chunks[0].embedding.length,
      });
      if (signal.aborted) return;
      const current = (await this.files.load()).get(evidenceId) ?? page;
      await this.files.update([{ ...current, state: "indexed", chunks: chunks.length }]);
      if (!(await this.evict(evidenceId, write.removed)) && !page.cited) write.declined = true;
    }, signal);
  }

  private async resetIndexedRecords(): Promise<void> {
    const indexed = [...(await this.files.load()).values()].filter(
      (page) => page.state === "indexed",
    );
    if (indexed.length) {
      await this.files.update(indexed.map((page) => ({ ...page, state: "words-only", chunks: 0 })));
      this.searchIndex.reset();
    }
  }

  private async mark(
    evidenceIds: readonly string[],
    update: Partial<Pick<ChatWebPageRecord, "status" | "cited">>,
  ): Promise<void> {
    await this.write(async (pages) => {
      const usedAt = this.options.now().toISOString();
      const records = evidenceIds.flatMap((id) => {
        const page = pages.get(id);
        return page ? [{ ...page, ...update, usedAt }] : [];
      });
      if (records.length) await this.files.update(records);
    });
  }

  private async evict(keep: string, removed: Set<string>): Promise<boolean> {
    if ((await this.measureSize()) <= this.options.limits.maxBytes) return true;
    const candidates = [...(await this.files.load()).values()]
      .filter((page) => !page.cited && page.evidenceId !== keep)
      .sort(
        (left, right) =>
          left.status.localeCompare(right.status) || left.usedAt.localeCompare(right.usedAt),
      );
    for (const page of candidates) {
      if (page.state === "indexed") await this.vectors.remove(page);
      await this.files.remove(page.evidenceId);
      removed.add(page.evidenceId);
      if ((await this.measureSize()) <= this.options.limits.maxBytes) return true;
    }
    return false;
  }

  private async measureSize(): Promise<number> {
    return (await this.files.size()) + (await this.vectors.size());
  }

  private async clearFiles(): Promise<void> {
    await this.files.clear();
    this.vectors.forget();
    this.searchIndex.reset();
    this.removed.clear();
  }

  private write<T>(
    run: (pages: Map<string, ChatWebPageRecord>, write: WriteOptions) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T | undefined> {
    const background = this.background;
    const linked = signal ? linkChatWebAbort(background, signal) : undefined;
    const writeSignal = linked?.signal ?? background;
    return this.enqueue(async () => {
      if (writeSignal.aborted) return;
      await this.files.prepareWrite();
      const write: WriteOptions = { removed: new Set() };
      let result: T | undefined;
      let committed = false;
      try {
        committed = await this.transaction.run(async () => {
          result = await run(await this.files.load(), write);
          return !write.declined;
        }, writeSignal);
      } finally {
        if (!committed) {
          this.files.forget();
          this.vectors.forget();
        }
      }
      if (!committed) return;
      const stale = write.staleEmbedding;
      if (stale && this.jobs.embeddings.get(stale.id) === stale.job) {
        this.jobs.embeddings.delete(stale.id);
        stale.job.abort();
      }
      for (const evidenceId of write.removed) {
        this.searchIndex.forgetPage(evidenceId);
        this.jobs.embeddings.delete(evidenceId);
      }
      if (write.reread) this.removed.delete(write.reread);
      return result;
    }, "write").finally(() => linked?.dispose());
  }

  private enqueue<T>(run: () => Promise<T>, mode: "read" | "write" | "clear" = "read"): Promise<T> {
    const result = this.queue.then(async () => {
      if (mode !== "clear") await this.transaction.recover(mode === "write");
      return run();
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
}
