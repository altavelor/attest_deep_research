import type { WebPageFetchFailure, WebPageFetchOptions } from "@application/ports";
import { pageFetchAbortFailure, pageFetchRejection } from "@application/web";
import { isPositiveFiniteNumber, scheduleTimeout } from "@shared";

const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

interface FetchDeadline {
  signal: AbortSignal;
  remainingMs(): number;
}

export async function withFetchDeadline<T>(
  options: WebPageFetchOptions,
  runtimeTimeoutMs: number | undefined,
  fetch: (deadline: FetchDeadline) => Promise<T>,
): Promise<T | WebPageFetchFailure> {
  const caller = options.signal;
  if (caller?.aborted) return pageFetchAbortFailure(true);

  const runtimeDefault = isPositiveFiniteNumber(runtimeTimeoutMs)
    ? runtimeTimeoutMs
    : DEFAULT_FETCH_TIMEOUT_MS;
  const requestedTimeout = options.timeoutMs;
  const timeoutMs = Math.floor(
    isPositiveFiniteNumber(requestedTimeout) ? requestedTimeout : runtimeDefault,
  );
  if (timeoutMs === 0) return pageFetchAbortFailure(false);

  const expiresAt = performance.now() + timeoutMs;
  const controller = new AbortController();
  const deadline = {
    signal: controller.signal,
    remainingMs: () => Math.floor(expiresAt - performance.now()),
  };

  let resolveAbort!: (failure: WebPageFetchFailure) => void;
  const aborted = new Promise<WebPageFetchFailure>((resolve) => {
    resolveAbort = resolve;
  });
  const abort = () => {
    resolveAbort(pageFetchAbortFailure(caller?.aborted === true));
    controller.abort();
  };
  const timeout = scheduleTimeout(abort, timeoutMs);
  caller?.addEventListener("abort", abort, { once: true });

  try {
    const result = await Promise.race([aborted, fetch(deadline)]);
    return caller?.aborted ? pageFetchAbortFailure(true) : result;
  } catch (error) {
    return caller?.aborted ? pageFetchAbortFailure(true) : pageFetchRejection(error);
  } finally {
    timeout.cancel();
    caller?.removeEventListener("abort", abort);
  }
}
