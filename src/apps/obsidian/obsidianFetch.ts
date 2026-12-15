import { requestUrl } from "obsidian";
import {
  linkAbortSignals,
  scheduleTimeout,
  toError,
  type ConcurrencyLimiter,
  type ScheduledTimeout,
} from "@shared";

/** Optionally holds a transport slot until the native request settles, including after caller abort. */
export function createObsidianRequestFetch(
  limiter?: ConcurrencyLimiter,
  admissionTimeoutMs?: number,
) {
  return async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
    timeoutMs?: number,
  ): Promise<Response> => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const caller = init?.signal ?? undefined;
    if (caller?.aborted) throw abortReason(caller);
    const deadline = timeoutMs === undefined ? undefined : new AbortController();
    const linked = deadline && linkAbortSignals(deadline.signal, caller);
    const signal = linked?.signal ?? caller;
    let timer: ScheduledTimeout | undefined;
    const admission =
      limiter && admissionTimeoutMs !== undefined ? new AbortController() : undefined;
    const queued = admission && linkAbortSignals(admission.signal, signal);
    const admissionTimer =
      admission && admissionTimeoutMs !== undefined
        ? scheduleTimeout(() => admission.abort(), admissionTimeoutMs)
        : undefined;

    const send = () => {
      admissionTimer?.cancel();
      queued?.dispose();
      if (deadline && timeoutMs !== undefined) {
        timer = scheduleTimeout(() => deadline.abort(), timeoutMs);
      }
      return requestUrl({
        url,
        method: init?.method ?? "GET",
        headers: normalizeFetchHeaders(init?.headers),
        body: normalizeFetchBody(init?.body),
        throw: false,
      }).catch((reason: unknown) => {
        throw errorFrom(reason);
      });
    };
    try {
      const request = limiter ? limiter.run(send, queued?.signal ?? signal) : send();
      const response = signal ? await raceAbort(request, signal) : await request;
      return new Response(response.arrayBuffer, {
        status: response.status,
        headers: response.headers,
      });
    } finally {
      admissionTimer?.cancel();
      queued?.dispose();
      timer?.cancel();
      linked?.dispose();
    }
  };
}

export const obsidianRequestFetch = createObsidianRequestFetch();

function raceAbort<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    void request.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(toError(error));
      },
    );
  });
}

function errorFrom(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error("The Obsidian request failed.");
}

function abortError(): Error {
  const error = new Error("The request was aborted.");
  error.name = "AbortError";
  return error;
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : abortError();
}

function normalizeFetchHeaders(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) {
    return {};
  }

  if (headers instanceof Headers) {
    const entries: Record<string, string> = {};
    headers.forEach((value, key) => {
      entries[key] = value;
    });
    return entries;
  }

  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }

  return headers;
}

function normalizeFetchBody(body: BodyInit | null | undefined): string | ArrayBuffer | undefined {
  if (typeof body === "string" || body instanceof ArrayBuffer) {
    return body;
  }

  return undefined;
}
