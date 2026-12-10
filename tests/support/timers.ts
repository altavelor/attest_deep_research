import { vi } from "vitest";

import type * as Shared from "@shared";

/** Returns the shared module with `scheduleTimeout` on the global timers, which `vi.useFakeTimers` controls; mock `@shared` with it. */
export function withGlobalTimers(shared: typeof Shared): typeof Shared {
  return {
    ...shared,
    scheduleTimeout: (callback: () => void, delayMs: number) => {
      const handle = setTimeout(callback, delayMs);
      return { cancel: () => clearTimeout(handle) };
    },
  };
}

/** Resolves with the value once the given time has passed on the clock, for replies under a fake clock. */
export function replyAfter<T>(delayMs: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(resolve, delayMs, value));
}

/** Runs an operation under a fake clock and advances it by exactly the given time, so a deadline elapses without waiting on the real clock. */
export async function runPastDeadline<T>(
  elapsedMs: number,
  operation: () => Promise<T>,
): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const pending = operation();
    await vi.advanceTimersByTimeAsync(elapsedMs);
    return await pending;
  } finally {
    vi.useRealTimers();
  }
}

/**
 * Sends a request over a transport that answers only by failing on abort, lets the given time pass
 * under a fake clock and tells whether the request was aborted by then. A stop signal handed to the
 * request ends it afterwards.
 */
export async function abortedPastDeadline(
  elapsedMs: number,
  send: (transport: typeof fetch, stop: AbortSignal) => Promise<unknown>,
): Promise<boolean> {
  const stop = new AbortController();
  let request: AbortSignal | null = null;
  const transport = ((_url: unknown, init?: RequestInit) => {
    const signal = init!.signal!;
    request = signal;
    return new Promise<Response>((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  }) as typeof fetch;
  let settled: Promise<unknown> = Promise.resolve();
  const read = await runPastDeadline(elapsedMs, async () => {
    settled = send(transport, stop.signal).catch(() => undefined);
    return () => (request as AbortSignal | null)?.aborted === true;
  });
  const aborted = read();
  stop.abort(new DOMException("Stopped", "AbortError"));
  await settled;
  return aborted;
}
