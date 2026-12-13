import { ConcurrencyLimiter, mapWithConcurrency } from "@shared";

export const CHAT_PAGE_READ_CONCURRENCY = 3;

export class ChatPageReader {
  constructor(
    private readonly read: (url: string, signal: AbortSignal) => Promise<boolean>,
    private readonly limiter = new ConcurrencyLimiter(CHAT_PAGE_READ_CONCURRENCY),
  ) {}

  async readAgain(urls: readonly string[], signal: AbortSignal): Promise<{ failed: number }> {
    const outcomes = await Promise.all(
      urls.map((url) => this.limiter.run(() => this.read(url, signal), signal).catch(() => false)),
    );
    return { failed: outcomes.filter((ok) => !ok).length };
  }
}

/** Reads a selection in bounded flights and reports each completed page. */
export async function readSelectedChatPages(
  reader: Pick<ChatPageReader, "readAgain">,
  urls: readonly string[],
  signal: AbortSignal,
  onProgress: (completed: number) => void,
): Promise<{ failed: number }> {
  let completed = 0;
  let failed = 0;
  await mapWithConcurrency(urls, CHAT_PAGE_READ_CONCURRENCY, async (url) => {
    if (signal.aborted) return;
    const result = await reader.readAgain([url], signal).catch(() => ({ failed: 1 }));
    if (signal.aborted) return;
    failed += result.failed;
    completed += 1;
    onProgress(completed);
  });
  return { failed };
}
