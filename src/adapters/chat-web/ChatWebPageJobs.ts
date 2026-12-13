import type { ChatWebPages } from "@application/ports";

export interface ChatWebEmbeddingJob {
  model: string;
  promise: Promise<void>;
}

export class ChatWebPageJobs {
  private readonly expected = new Set<Promise<void>>();
  readonly embeddings = new Map<string, ChatWebEmbeddingJob>();
  readonly downloads = new Map<string, Promise<void>>();

  expect(job: Promise<void>): void {
    if (this.expected.has(job)) return;
    this.expected.add(job);
    const forget = () => {
      this.expected.delete(job);
    };
    void job.then(forget, forget);
  }

  watch<T>(map: Map<string, T>, evidenceId: string, entry: T, job: Promise<void>): void {
    map.set(evidenceId, entry);
    const forget = () => {
      if (map.get(evidenceId) === entry) map.delete(evidenceId);
    };
    void job.then(forget, forget);
  }

  async settle({
    timeoutMs,
    signal,
  }: {
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<{ pending: number }> {
    if (!this.expected.size || timeoutMs <= 0 || signal?.aborted) {
      return { pending: this.expected.size };
    }
    let stopped = false;
    let stop!: () => void;
    const deadline = new Promise<void>((resolve) => {
      stop = () => {
        stopped = true;
        resolve();
      };
    });
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      while (this.expected.size && !stopped) {
        await Promise.race([Promise.allSettled(this.expected), deadline]);
      }
      return { pending: this.expected.size };
    } finally {
      clearTimeout(timer);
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

/** Ties a caller's work to the lifetime of the current chat index. */
export function linkChatWebAbort(background: AbortSignal, caller?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (background.aborted || caller?.aborted) {
    abort();
  } else {
    background.addEventListener("abort", abort, { once: true });
    caller?.addEventListener("abort", abort, { once: true });
  }
  return {
    signal: controller.signal,
    abort,
    dispose: () => {
      caller?.removeEventListener("abort", abort);
      background.removeEventListener("abort", abort);
    },
  };
}
