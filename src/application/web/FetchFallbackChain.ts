import {
  PageFetchProvider,
  SearchProvider,
  SearchProviderResult,
  WebDocumentFetchResult,
  WebPageFetchFailure,
  WebPageFetchOptions,
  WebPageFetchResult,
  WebPageFetchSafety,
  WebPageMetadataResult,
  WebSearchOptions,
} from "@application/ports";
import { isBotCheckPage } from "@core/web";
import { isPositiveFiniteNumber } from "@shared";
import { pageFetchAbortFailure, pageFetchRejection, pageFetchSafety } from "./pageFetchErrors";

export interface FetchFallbackChainOptions {
  primary: SearchProvider;
  fallbacks: PageFetchProvider[];
  fallbackTimeoutMs?: number;
  now?: () => number;

  onFallback?(providerId: string, failure: WebPageFetchResult): void;
}

export class FetchFallbackChain implements SearchProvider {
  constructor(private readonly options: FetchFallbackChainOptions) {}

  search(query: string, options?: WebSearchOptions): Promise<SearchProviderResult[]> {
    return this.options.primary.search(query, options);
  }

  async fetchPage(url: string, options?: WebPageFetchOptions): Promise<WebPageFetchResult> {
    const signal = options?.signal;
    if (signal?.aborted) return pageFetchAbortFailure(true);

    let firstFailure: WebPageFetchFailure | undefined;
    let safety: WebPageFetchSafety | undefined;
    const fallbackFailures: { provider: string; code: string; status?: number }[] = [];
    const now = this.options.now ?? Date.now;
    const deadline = isPositiveFiniteNumber(options?.totalTimeoutMs)
      ? now() + options.totalTimeoutMs
      : Infinity;

    const primary = this.options.primary;
    const fetchPrimary = primary.fetchPage;
    if (fetchPrimary) {
      const attempt = withinBudget(options, deadline - now());
      const result = await fetchPageAttempt(() => fetchPrimary.call(primary, url, attempt));
      if (signal?.aborted) return pageFetchAbortFailure(true);
      if (result.ok) return result;
      this.options.onFallback?.("primary", result);
      firstFailure = result;
      safety = pageFetchSafety(result);
    }

    const { fallbackTimeoutMs } = this.options;
    const requestedTimeoutMs = options?.timeoutMs;
    const fallbackOptions = isPositiveFiniteNumber(fallbackTimeoutMs)
      ? {
          ...options,
          timeoutMs: isPositiveFiniteNumber(requestedTimeoutMs)
            ? Math.min(requestedTimeoutMs, fallbackTimeoutMs)
            : fallbackTimeoutMs,
        }
      : options;

    for (const provider of this.options.fallbacks) {
      if (signal?.aborted) return pageFetchAbortFailure(true);
      const leftMs = deadline - now();
      if (leftMs <= 0) break;
      const attempt = withinBudget(fallbackOptions, leftMs);
      const result = await fetchPageAttempt(() => provider.fetchPage(url, attempt));
      if (signal?.aborted) return pageFetchAbortFailure(true);
      if (result.ok) return result;
      this.options.onFallback?.(provider.id, result);
      safety ??= pageFetchSafety(result);

      if (!firstFailure) {
        firstFailure = result;
        continue;
      }
      const { code, details } = result.error;
      const status = details?.status;
      fallbackFailures.push({
        provider: provider.id,
        code,
        ...(typeof status === "number" ? { status } : {}),
      });
    }

    if (signal?.aborted) return pageFetchAbortFailure(true);
    const { error } = firstFailure ?? unavailable();
    return {
      ok: false,
      error: { ...error, details: { ...error.details, fallbacks: fallbackFailures } },
      ...(safety ? { safety } : {}),
    };
  }

  async fetchMetadata(url: string, options?: WebPageFetchOptions): Promise<WebPageMetadataResult> {
    if (!this.options.primary.fetchMetadata) {
      return unavailable();
    }
    return this.options.primary.fetchMetadata(url, options);
  }

  async fetchDocument(url: string, options?: WebPageFetchOptions): Promise<WebDocumentFetchResult> {
    if (!this.options.primary.fetchDocument) {
      return unavailable();
    }
    return this.options.primary.fetchDocument(url, options);
  }
}

/** Returns the options of one attempt, its timeout cut to what is left of the page's total budget. */
function withinBudget(
  options: WebPageFetchOptions | undefined,
  leftMs: number,
): WebPageFetchOptions | undefined {
  if (!Number.isFinite(leftMs)) return options;
  const requestedMs = options?.timeoutMs;
  const timeoutMs = isPositiveFiniteNumber(requestedMs) ? Math.min(requestedMs, leftMs) : leftMs;
  return { ...options, timeoutMs };
}

async function fetchPageAttempt(
  fetchPage: () => Promise<WebPageFetchResult>,
): Promise<WebPageFetchResult> {
  try {
    const result = await fetchPage();
    if (
      result.ok &&
      result.contentType !== "application/pdf" &&
      result.truncated === false &&
      isBotCheckPage(result.content)
    ) {
      return {
        ok: false,
        error: {
          code: "web-fetch-blocked",
          message: "The site answered with a bot check instead of the page.",
          retryable: false,
        },
      };
    }
    return result;
  } catch (error) {
    const failure = pageFetchRejection(error);
    return (error as { name?: unknown } | null)?.name === "AbortError"
      ? { ...failure, safety: "web-fetch-cancelled" }
      : failure;
  }
}

function unavailable(): WebPageFetchFailure {
  return {
    ok: false,
    error: {
      code: "web-fetch-unavailable",
      message: "No page-fetch provider is configured.",
      retryable: false,
    },
  };
}
