import type { ChatWebDownload, ChatWebJobPage, ChatWebPages } from "@application/ports";
import { hostAllowed } from "@core/web";
import { linkAbortSignals as linkChatWebAbort, scheduleTimeout } from "@shared";

export { linkChatWebAbort };

export interface ChatWebWrite {
  declined?: boolean;
  removed: Set<string>;
  cite?: string;
  changed?: string;
  staleEmbedding?: { id: string; job: ChatWebEmbeddingJob };
}

export interface ChatWebEmbeddingJob {
  model: string;
  promise: Promise<void>;
  hasReadText?: true;
  generation?: number;
  abort(): void;
}

export class ChatWebPageJobs {
  private readonly expected = new Map<Promise<void>, ChatWebJobPage | undefined>();
  readonly embeddings = new Map<string, ChatWebEmbeddingJob>();
  readonly downloads = new Map<string, ChatWebDownload>();

  get busy(): boolean {
    return this.expected.size > 0 || this.embeddings.size > 0 || this.downloads.size > 0;
  }

  expect(job: Promise<void>, page?: ChatWebJobPage): void {
    if (this.expected.has(job)) return;
    this.expected.set(job, page);
    const forget = () => {
      this.expected.delete(job);
    };
    void job.then(forget, forget);
  }

  watch<T>(map: Map<string, T>, evidenceId: string, entry: T, job: Promise<unknown>): void {
    map.set(evidenceId, entry);
    const forget = () => {
      if (map.get(evidenceId) === entry) map.delete(evidenceId);
    };
    void job.then(forget, forget);
  }

  private unfinished(
    hosts: readonly string[],
    evidenceIds?: readonly string[],
  ): Promise<unknown>[] {
    const selected = evidenceIds && new Set(evidenceIds);
    const expected = Array.from(this.expected).flatMap(([job, page]) =>
      (!selected || (page?.evidenceId !== undefined && selected.has(page.evidenceId))) &&
      (hosts.length === 0 ||
        (page &&
          hostAllowed(page.url, hosts) &&
          (page.finalUrl === undefined || hostAllowed(page.finalUrl, hosts))))
        ? [job]
        : [],
    );
    if (!selected) return expected;
    const running = Array.from(selected).flatMap((id) => {
      const download = this.downloads.get(id);
      const embedding = this.embeddings.get(id)?.promise;
      return [...(download ? [download] : []), ...(embedding ? [embedding] : [])];
    });
    return Array.from(new Set<Promise<unknown>>([...expected, ...running]));
  }

  async settle({
    timeoutMs,
    signal,
    hosts = [],
    evidenceIds,
  }: {
    timeoutMs: number;
    signal?: AbortSignal;
    hosts?: readonly string[];
    evidenceIds?: readonly string[];
  }): Promise<{ pending: number }> {
    const matching = () => this.unfinished(hosts, evidenceIds);
    let jobs = matching();
    if (!jobs.length || timeoutMs <= 0 || signal?.aborted) {
      return { pending: jobs.length };
    }
    let stopped = false;
    let stop!: () => void;
    const deadline = new Promise<void>((resolve) => {
      stop = () => {
        stopped = true;
        resolve();
      };
    });
    const timer = scheduleTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      while (jobs.length && !stopped) {
        await Promise.race([Promise.allSettled(jobs), deadline]);
        jobs = matching();
      }
      return { pending: jobs.length };
    } finally {
      timer.cancel();
      signal?.removeEventListener("abort", stop);
    }
  }

  clear(): void {
    this.expected.clear();
    this.downloads.clear();
    this.embeddings.clear();
  }
}

const pageReads = new WeakMap<ChatWebPages, Map<string, Set<() => void>>>();

/** Cancels readers that entered before this page was removed, including readers waiting for a download. */
export function abortChatWebPageReads(pages: ChatWebPages, evidenceId: string): void {
  const reads = pageReads.get(pages);
  const generation = reads?.get(evidenceId);
  reads?.delete(evidenceId);
  generation?.forEach((abort) => abort());
}

export function hasChatWebPageReads(pages: ChatWebPages, evidenceId?: string): boolean {
  const reads = pageReads.get(pages);
  return evidenceId === undefined ? Boolean(reads?.size) : reads?.has(evidenceId) === true;
}

/** Links a read to the chat and to the page's current removal generation. */
export function linkChatWebPageRead(pages: ChatWebPages, evidenceId: string, caller?: AbortSignal) {
  let reads = pageReads.get(pages);
  if (!reads) {
    reads = new Map();
    pageReads.set(pages, reads);
  }
  let generation = reads.get(evidenceId);
  if (!generation) {
    generation = new Set();
    reads.set(evidenceId, generation);
  }
  const linked = linkChatWebAbort(pages.background, caller);
  generation.add(linked.abort);
  return {
    signal: linked.signal,
    dispose: () => {
      linked.dispose();
      generation.delete(linked.abort);
      if (generation.size === 0 && reads.get(evidenceId) === generation) reads.delete(evidenceId);
    },
  };
}
