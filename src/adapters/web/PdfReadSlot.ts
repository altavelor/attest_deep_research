import type { ConcurrencyLimiter } from "@shared";

/**
 * One page read's place in the queue of PDF reads that share a limiter. Waiting for the place
 * stops with the read's signal, and releasing a place never taken does nothing.
 */
export class PdfReadSlot {
  private done?: () => void;

  constructor(
    private readonly limiter: ConcurrencyLimiter,
    private readonly signal?: AbortSignal,
  ) {}

  acquire(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.limiter
        .run(
          () =>
            new Promise<void>((release) => {
              this.done = release;
              resolve();
            }),
          this.signal,
        )
        .catch(reject);
    });
  }

  release(): void {
    this.done?.();
    this.done = undefined;
  }
}
