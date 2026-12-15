import { toError } from "./rejection";

/**
 * Map over items with a bounded number of in-flight tasks. Results keep the
 * input order regardless of completion order; the first rejection propagates
 * once the already-started tasks settle.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const workers = Math.max(1, Math.min(Math.floor(limit), items.length));
  let next = 0;

  const run = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await task(items[index], index);
    }
  };

  await Promise.all(Array.from({ length: workers }, run));

  return results;
}

/** Runs at most `limit` started operations at a time and queues the rest in arrival order. */
export class ConcurrencyLimiter {
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal?.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          const index = this.queue.indexOf(start);
          this.queue.splice(index, 1);
          reject(toError(signal?.reason));
        };
        this.queue.push(start);
        signal?.addEventListener("abort", abort, { once: true });
      });
    } else {
      this.active += 1;
    }
    try {
      signal?.throwIfAborted();
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}
