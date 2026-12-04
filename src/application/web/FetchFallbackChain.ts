import {
  PageFetchProvider,
  SearchProvider,
  SearchProviderResult,
  WebDocumentFetchResult,
  WebPageFetchFailure,
  WebPageFetchOptions,
  WebPageFetchResult,
  WebPageMetadataResult,
  WebSearchOptions,
} from "@application/ports";
import { isBotCheckPage } from "@core/web";

export interface FetchFallbackChainOptions {
  primary: SearchProvider;
  fallbacks: PageFetchProvider[];
  fallbackTimeoutMs?: number;

  onFallback?(providerId: string, failure: WebPageFetchResult): void;
}

export class FetchFallbackChain implements SearchProvider {
  constructor(private readonly options: FetchFallbackChainOptions) {}

  search(query: string, options?: WebSearchOptions): Promise<SearchProviderResult[]> {
    return this.options.primary.search(query, options);
  }

  async fetchPage(url: string, options?: WebPageFetchOptions): Promise<WebPageFetchResult> {
    let firstFailure: WebPageFetchFailure | undefined;
    const fallbackFailures: { provider: string; code: string; status?: number }[] = [];

    if (this.options.primary.fetchPage) {
      const result = rejectBotCheck(await this.options.primary.fetchPage(url, options));
      if (result.ok) return result;
      this.options.onFallback?.("primary", result);
      firstFailure = result;
    }

    const { fallbackTimeoutMs } = this.options;
    const fallbackOptions =
      fallbackTimeoutMs === undefined
        ? options
        : {
            ...options,
            timeoutMs: Math.min(options?.timeoutMs ?? fallbackTimeoutMs, fallbackTimeoutMs),
          };

    for (const provider of this.options.fallbacks) {
      const result = rejectBotCheck(await provider.fetchPage(url, fallbackOptions));
      if (result.ok) return result;
      this.options.onFallback?.(provider.id, result);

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

    const { error } = firstFailure ?? unavailable();
    return {
      ok: false,
      error: { ...error, details: { ...error.details, fallbacks: fallbackFailures } },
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

function rejectBotCheck(result: WebPageFetchResult): WebPageFetchResult {
  if (result.ok && isBotCheckPage(result.content)) {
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
