import { ConcurrencyLimiter } from "@shared";

export const CHAT_PAGE_READ_CONCURRENCY = 3;

interface PreparedPageRead {
  signal: AbortSignal;
  run: () => Promise<boolean>;
  dispose?(): void;
}

/** Captures each page’s cancellation signal before queueing the read. */
export class ChatPageReader {
  constructor(
    private readonly prepare: (url: string, signal: AbortSignal) => PreparedPageRead | undefined,
    private readonly limiter = new ConcurrencyLimiter(CHAT_PAGE_READ_CONCURRENCY),
  ) {}

  async readAgain(
    urls: readonly string[],
    signal: AbortSignal,
    onProgress?: (completed: number) => void,
  ): Promise<{ failed: number }> {
    let completed = 0;
    const outcomes = await Promise.all(
      urls.map(async (url) => {
        const ok = await this.readOne(url, signal).catch(() => false);
        completed += 1;
        if (!signal.aborted) onProgress?.(completed);
        return ok;
      }),
    );
    return { failed: outcomes.filter((ok) => !ok).length };
  }

  private async readOne(url: string, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const read = this.prepare(url, signal);
    if (!read) return false;
    try {
      return await this.limiter.run(read.run, read.signal);
    } finally {
      read.dispose?.();
    }
  }
}
