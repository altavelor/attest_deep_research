import type { ChatWebPages, FileSystemPort } from "@application/ports";
import type { ChatWebPageInput, ChatWebPageRecord } from "@core/chat/chatWebPage";
import { DEFAULT_PAGE_CACHE_LIMITS } from "@core/web";
import { resolveInsideVaultFolder } from "@shared";
import { ChatWebFileTransaction } from "./ChatWebFileTransaction";
import { ChatWebPageFiles } from "./ChatWebPageFiles";
import { ChatWebPageJobs } from "./ChatWebPageJobs";
import { ChatWebPageVectors, embedWebPage, type ChatWebEmbedding } from "./ChatWebPageVectors";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

interface WriteOptions {
  declined?: boolean;
  removed: Set<string>;
  downloaded?: { id: string; read: boolean };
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
  private readonly jobs = new ChatWebPageJobs();
  private readonly removed = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private controller = new AbortController();
  private closed = false;

  constructor(
    private readonly options: FileChatWebPageOptions,
    folder: string,
  ) {
    this.transaction = new ChatWebFileTransaction(options.fileSystem, folder, options.onWarning);
    this.files = new ChatWebPageFiles(
      this.transaction.files,
      folder,
      DEFAULT_PAGE_CACHE_LIMITS.maxPageChars,
      options.onWarning,
    );
    this.vectors = new ChatWebPageVectors(
      this.transaction.files,
      resolveInsideVaultFolder(folder, "vectors"),
      options.now,
      () => this.resetIndexedRecords(),
    );
  }

  get maxPageChars(): number {
    return this.options.limits.maxPageChars;
  }

  get background(): AbortSignal {
    return this.controller.signal;
  }

  save(input: ChatWebPageInput): Promise<ChatWebPageRecord | undefined> {
    return this.write(async (pages, write) => {
      const id = input.evidenceId;
      if (input.status === "found" && this.removed.has(id)) return;
      const existing = pages.get(id);
      write.downloaded = { id, read: input.status === "read" };
      if (
        existing &&
        existing.state !== "failed" &&
        !existing.origin &&
        (input.origin ||
          (input.status === "found" && (existing.status === "read" || existing.cited)))
      ) {
        return structuredClone(existing);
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
        cited: existing?.cited ?? false,
      };
      if (!sameVersion && existing?.state === "indexed") await this.vectors.remove(existing);
      await this.files.save(page, bytes);
      if (!(await this.evict(id, write.removed)) && !page.cited) {
        write.declined = true;
        return undefined;
      }
      return structuredClone(page);
    }).catch((error: unknown) => {
      this.options.onWarning(error);
      return undefined;
    });
  }

  embed(evidenceId: string, signal?: AbortSignal): Promise<void> {
    const background = this.background;
    if (background.aborted || signal?.aborted) return Promise.resolve();
    const running = this.jobs.embeddings.get(evidenceId);
    if (running) return running;
    const controller = new AbortController();
    const abort = () => controller.abort();
    background.addEventListener("abort", abort, { once: true });
    signal?.addEventListener("abort", abort, { once: true });
    const job = this.embedCurrent(evidenceId, controller.signal)
      .catch((error: unknown) => {
        if (
          !controller.signal.aborted &&
          !(error instanceof Error && error.name === "AbortError")
        ) {
          this.options.onWarning(error);
        }
      })
      .finally(() => {
        signal?.removeEventListener("abort", abort);
        background.removeEventListener("abort", abort);
      });
    this.jobs.watch(this.jobs.embeddings, evidenceId, job);
    this.jobs.expect(job);
    return job;
  }

  expect(job: Promise<void>): void {
    if (!this.closed) this.jobs.expect(job);
  }

  track(evidenceId: string, download: Promise<void>): void {
    if (!this.closed && !this.removed.has(evidenceId)) {
      this.jobs.watch(this.jobs.downloads, evidenceId, download);
    }
  }

  pending(evidenceId: string): Promise<void> | undefined {
    return this.jobs.downloads.get(evidenceId);
  }

  settle(options: { timeoutMs: number; signal?: AbortSignal }): Promise<{ pending: number }> {
    return this.jobs.settle(options);
  }

  async recordFailure(input: Parameters<ChatWebPages["recordFailure"]>[0]): Promise<void> {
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
    }).catch(this.options.onWarning);
  }

  get(evidenceId: string): Promise<ChatWebPageRecord | undefined> {
    return this.enqueue(async () => {
      const page = (await this.files.load()).get(evidenceId);
      return page && structuredClone(page);
    });
  }

  text(evidenceId: string): Promise<string | undefined> {
    return this.enqueue(async () => {
      const page = (await this.files.load()).get(evidenceId);
      return page && page.state !== "failed" ? this.files.text(evidenceId) : undefined;
    });
  }

  list(): Promise<ChatWebPageRecord[]> {
    return this.enqueue(async () => structuredClone([...(await this.files.load()).values()]));
  }

  async markRead(evidenceId: string): Promise<void> {
    await this.mark([evidenceId], { status: "read" });
  }

  async markCited(evidenceIds: readonly string[]): Promise<void> {
    await this.mark(evidenceIds, { cited: true });
  }

  async remove(evidenceId: string): Promise<void> {
    await this.write(async (pages, write) => {
      this.removed.add(evidenceId);
      const page = pages.get(evidenceId);
      if (page?.state === "indexed") await this.vectors.remove(page);
      await this.files.remove(evidenceId);
      write.removed.add(evidenceId);
    });
  }

  clear(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.controller.abort();
    this.controller = new AbortController();
    this.jobs.clear();
    return this.enqueue(() => this.clearFiles(), false);
  }

  delete(): Promise<void> {
    this.close();
    return this.enqueue(() => this.clearFiles(), false);
  }

  close(): void {
    this.closed = true;
    this.controller.abort();
    this.jobs.clear();
  }

  size(): Promise<number> {
    return this.enqueue(() => this.measureSize());
  }

  private async embedCurrent(evidenceId: string, signal: AbortSignal): Promise<void> {
    const source = await this.write(async (pages) => {
      if (signal.aborted) return;
      const config = this.options.embedding();
      if (!config) return;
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
      return text ? { page, text, config, job: this.jobs.embeddings.get(evidenceId) } : undefined;
    });
    if (!source) return;
    const chunks = await embedWebPage(source.page, source.text, source.config, signal);
    if (!chunks.length || signal.aborted) return;
    await this.write(async (pages, write) => {
      const page = pages.get(evidenceId);
      if (
        signal.aborted ||
        !page ||
        page.version !== source.page.version ||
        page.url !== source.page.url ||
        this.jobs.embeddings.get(evidenceId) !== source.job ||
        this.options.embedding()?.model !== source.config.model
      )
        return;
      await this.vectors.write(page, chunks, {
        embeddingModel: source.config.model,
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
    if (indexed.length)
      await this.files.update(indexed.map((page) => ({ ...page, state: "words-only", chunks: 0 })));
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

  private forgetWork(evidenceId: string): void {
    this.jobs.downloads.delete(evidenceId);
    this.jobs.embeddings.delete(evidenceId);
  }

  private async clearFiles(): Promise<void> {
    await this.files.clear();
    this.vectors.forget();
    this.removed.clear();
  }

  private write<T>(
    run: (pages: Map<string, ChatWebPageRecord>, write: WriteOptions) => Promise<T>,
    signal = this.background,
  ): Promise<T | undefined> {
    return this.enqueue(async () => {
      if (signal.aborted) return;
      await this.files.prepareWrite();
      const write: WriteOptions = { removed: new Set() };
      const cancel = () => write.declined === true || signal.aborted;
      try {
        const result = await this.transaction.run(
          async () => run(await this.files.load(), write),
          signal,
          cancel,
        );
        if (cancel()) {
          this.forgetStagedState();
        } else {
          for (const evidenceId of write.removed) this.forgetWork(evidenceId);
          if (write.downloaded) {
            this.jobs.downloads.delete(write.downloaded.id);
            if (write.downloaded.read) this.removed.delete(write.downloaded.id);
          }
        }
        return result;
      } catch (error) {
        this.forgetStagedState();
        throw error;
      }
    });
  }

  private forgetStagedState(): void {
    this.files.forget();
    this.vectors.forget();
  }

  private enqueue<T>(run: () => Promise<T>, recover = true): Promise<T> {
    const result = this.queue.then(async () => {
      if (recover) await this.transaction.recover();
      return run();
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
}
