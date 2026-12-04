import type { WebPageFetchFailure, WebPageFetchOptions } from "@application/ports";
import { pageFetchRejection } from "@application/web";
import type { PluginRequestLogger } from "@adapters/settings/debugLogger";
import { fetchTransportOrUnavailable, positiveIntegerOrDefault } from "@shared";
import { withFetchDeadline } from "./fetchDeadline";

export interface FetchHttpRuntime {
  fetch?: typeof fetch;
  timeoutMs?: number;
  logger?: PluginRequestLogger;
}

export const DEFAULT_MAX_CONTENT_CHARS = 12_000;
const DEFAULT_MAX_RESPONSE_BYTES = 4_194_304;

export interface HttpRequestSpec {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}

type HttpTextResult = { ok: true; text: string; status: number } | WebPageFetchFailure;

export function requestText(
  spec: HttpRequestSpec,
  runtime: FetchHttpRuntime,
  options: WebPageFetchOptions = {},
): Promise<HttpTextResult> {
  return withFetchDeadline(options, runtime.timeoutMs, ({ signal }) =>
    readTextResponse(spec, runtime, signal, options.maxResponseBytes),
  );
}

export async function readTextResponse(
  spec: HttpRequestSpec,
  runtime: FetchHttpRuntime,
  signal: AbortSignal,
  maxResponseBytes: number | undefined,
): Promise<HttpTextResult> {
  signal.throwIfAborted();
  const fetchImpl = fetchTransportOrUnavailable(runtime.fetch);
  const context = { url: spec.url, method: spec.method ?? "GET", headers: spec.headers ?? {} };

  try {
    runtime.logger?.logRequest(context);
    const response = await fetchImpl(spec.url, {
      method: context.method,
      headers: context.headers,
      ...(spec.body !== undefined ? { body: spec.body } : {}),
      signal,
    });
    if (signal.aborted || !response.ok) {
      void response.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
    }
    runtime.logger?.logResponse({
      ...context,
      status: response.status,
      statusText: response.statusText,
    });
    if (!response.ok) {
      return fetchFailure(
        "web-fetch-http",
        `Fetch returned HTTP ${response.status}.`,
        response.status === 429 || response.status >= 500,
        { status: response.status },
      );
    }

    const maxBytes = positiveIntegerOrDefault(maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES);
    const text = await readBoundedText(response, signal, maxBytes);
    return text === undefined
      ? fetchFailure(
          "web-fetch-response-too-large",
          "Page response exceeded the size limit.",
          false,
          {
            maxBytes,
          },
        )
      : { ok: true, text, status: response.status };
  } catch (error) {
    signal.throwIfAborted();
    const failure = pageFetchRejection(error);
    runtime.logger?.logError(failure.error, context);
    return failure;
  }
}

async function readBoundedText(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<string | undefined> {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const reader = response.body?.getReader();
  if (!reader) return "";

  const cancel = () => void reader.cancel().catch(() => undefined);
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return text + decoder.decode();

      bytes += value.byteLength;
      if (bytes > maxBytes) {
        cancel();
        return undefined;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function fetchFailure(
  code: string,
  message: string,
  retryable: boolean,
  details?: Record<string, unknown>,
): WebPageFetchFailure {
  return {
    ok: false,
    error: { code, message, retryable, ...(details ? { details } : {}) },
  };
}
