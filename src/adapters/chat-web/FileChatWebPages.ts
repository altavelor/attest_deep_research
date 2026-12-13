import type { ChatWebPages, FileSystemPort } from "@application/ports";
import type { ChatWebPageInput, ChatWebPageRecord } from "@core/chat/chatWebPage";
import { resolveInsideVaultFolder } from "@shared";
import { ChatWebPageFiles, pageFileSize } from "./ChatWebPageFiles";
import { ChatWebPageJobs } from "./ChatWebPageJobs";
import { ChatWebPageVectors, embedWebPage, type ChatWebEmbedding } from "./ChatWebPageVectors";

const encoder = new TextEncoder();

export interface FileChatWebPageOptions {
  fileSystem: FileSystemPort;
  embedding: () => ChatWebEmbedding | null;
  limits: { maxPageChars: number; maxBytes: number };
  now: () => Date;
  onWarning: (error: unknown) => void;
}

export class FileChatWebPages implements ChatWebPages {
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
    this.files = new ChatWebPageFiles(options.fileSystem, folder, options.onWarning);
    this.vectors = new ChatWebPageVectors(
      options.fileSystem,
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
    return this.write(async (pages) => {
      const id = input.evidenceId;
      if (input.status === "found" && this.removed.has(id)) return;
      const existing = pages.get(id);
      this.jobs.downloads.delete(id);
      if (
        existing &&
        existing.state !== "failed" &&
        !existing.origin &&
        (input.origin ||
          (input.status === "found" && (existing.status === "read" || existing.cited)))
      ) {
        return copyRecord(existing);
      }
      const { text: fullText, ...fields } = input;
      const text = fullText.slice(0, this.maxPageChars);
      const sameVersion = existing?.version === input.version && existing.url === input.url;
      const now = this.options.now().toISOString();
      const page: ChatWebPageRecord = {
        ...copyRecord(fields),
        status: existing?.status === "read" ? "read" : input.status,
        truncated: input.truncated || text.length < fullText.length,
        state: sameVersion && existing.state === "indexed" ? "indexed" : "words-only",
        chunks: sameVersion ? existing.chunks : 0,
        chars: text.length,
        bytes: encoder.encode(text).byteLength,
        fetchedAt: now,
        usedAt: now,
        cited: existing?.cited ?? false,
      };
      if (!(await this.admit(page))) return undefined;
      await this.files.save(page, text, existing);
      if (!sameVersion && existing?.state === "indexed") {
        await this.vectors.remove(existing.url).catch(this.options.onWarning);
      }
      this.removed.delete(id);
      return copyRecord(page);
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
    await this.write(async (pages) => {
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
      if (await this.admit(failed)) await this.files.update([failed]);
    }).catch(this.options.onWarning);
  }

  get(evidenceId: string): Promise<ChatWebPageRecord | undefined> {
    return this.enqueue(async () => {
      const page = (await this.files.load()).get(evidenceId);
      return page && copyRecord(page);
    });
  }

  text(evidenceId: string): Promise<string | undefined> {
    return this.enqueue(async () => {
      const page = (await this.files.load()).get(evidenceId);
      return page && page.state !== "failed" ? this.files.text(evidenceId) : undefined;
    });
  }

  list(): Promise<ChatWebPageRecord[]> {
    return this.enqueue(async () => [...(await this.files.load()).values()].map(copyRecord));
  }

  async markRead(evidenceId: string): Promise<void> {
    await this.mark([evidenceId], { status: "read" });
  }

  async markCited(evidenceIds: readonly string[]): Promise<void> {
    await this.mark(evidenceIds, { cited: true });
  }

  async remove(evidenceId: string): Promise<void> {
    await this.write(async (pages) => {
      this.removed.add(evidenceId);
      const page = pages.get(evidenceId);
      if (page) await this.removePage(page);
      else this.forgetWork(evidenceId);
    });
  }

  clear(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.controller.abort();
    this.controller = new AbortController();
    this.jobs.clear();
    return this.enqueue(() => this.clearFiles());
  }

  delete(): Promise<void> {
    this.close();
    return this.enqueue(() => this.clearFiles());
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
    const source = await this.enqueue(async () => {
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
      const page = (await this.files.load()).get(evidenceId);
      if (!page || page.state === "failed") return;
      const existing = await this.vectors.existing(config.model);
      if (existing && (await this.files.load()).get(evidenceId)?.state === "indexed") return;
      const text = await this.files.text(evidenceId);
      return text ? { page, text, config, job: this.jobs.embeddings.get(evidenceId) } : undefined;
    });
    if (!source) return;
    const chunks = await embedWebPage(source.page, source.text, source.config, signal);
    if (!chunks.length || signal.aborted) return;
    await this.write(async (pages) => {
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
      await this.vectors.write(page.url, chunks, {
        embeddingModel: source.config.model,
        embeddingDimensions: chunks[0].embedding.length,
      });
      try {
        const current = (await this.files.load()).get(evidenceId) ?? page;
        await this.files.update([{ ...current, state: "indexed", chunks: chunks.length }]);
      } catch (error) {
        await this.vectors.remove(page.url).catch(this.options.onWarning);
        throw error;
      }
      if (!(await this.evict(evidenceId)) && !page.cited) {
        await this.vectors.remove(page.url);
        await this.files.update([{ ...page, state: "words-only", chunks: 0 }]);
      }
    });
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
      if (records.length) {
        await this.files.update(records);
        await this.evict();
      }
    });
  }

  private async admit(page: ChatWebPageRecord): Promise<boolean> {
    const cited = [...(await this.files.load()).values()].filter(
      (existing) => existing.cited && existing.evidenceId !== page.evidenceId,
    );
    if (!page.cited && pageFileSize([...cited, page]) > this.options.limits.maxBytes) return false;
    const fits = await this.evict(page.evidenceId, page);
    return fits || page.cited;
  }

  private async evict(keep?: string, incoming?: ChatWebPageRecord): Promise<boolean> {
    const measure = async () => {
      if (!incoming) return this.measureSize();
      const pages = new Map(await this.files.load());
      pages.set(incoming.evidenceId, incoming);
      return pageFileSize([...pages.values()]) + (await this.vectors.size());
    };
    if ((await measure()) <= this.options.limits.maxBytes) return true;
    const candidates = [...(await this.files.load()).values()]
      .filter((page) => !page.cited && page.evidenceId !== keep)
      .sort(
        (left, right) =>
          left.status.localeCompare(right.status) || left.usedAt.localeCompare(right.usedAt),
      );
    for (const page of candidates) {
      await this.removePage(page);
      if ((await measure()) <= this.options.limits.maxBytes) return true;
    }
    return false;
  }

  private async measureSize(): Promise<number> {
    return (await this.files.size()) + (await this.vectors.size());
  }

  private async removePage(page: ChatWebPageRecord): Promise<void> {
    this.forgetWork(page.evidenceId);
    if (page.state === "indexed") await this.vectors.remove(page.url);
    await this.files.remove(page);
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
    run: (pages: Map<string, ChatWebPageRecord>) => Promise<T>,
  ): Promise<T | undefined> {
    const signal = this.background;
    return this.enqueue(async () => {
      if (signal.aborted) return;
      await this.files.prepareWrite();
      return run(await this.files.load());
    });
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

function copyRecord<T extends { images?: ChatWebPageRecord["images"] }>(record: T): T {
  return {
    ...record,
    ...(record.images
      ? {
          images: record.images.map((image) => ({
            ...image,
            ...(image.vaultSource ? { vaultSource: { ...image.vaultSource } } : {}),
          })),
        }
      : {}),
  };
}
