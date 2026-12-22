import { AttestError } from "@core/errors";
import {
  SearchProvider,
  SearchProviderResult,
  WebPageFetchOptions,
  WebPageFetchResult,
  WebPageMetadataResult,
  WebDocumentFetchResult,
  WebSearchOptions,
} from "@application/ports";
import type { PdfPageTextParser } from "@adapters/extractors";
import type { PluginRequestLogger } from "@adapters/settings/debugLogger";
import {
  extractPageMetadata,
  extractReadableText,
  isDuckDuckGoChallengePage,
  parseDuckDuckGoResults,
} from "./DuckDuckGoParser";
import { HostRequestThrottle } from "./HostRequestThrottle";
import { readDataPage, readTextPage } from "./pageContent";
import { readFetchedPdfPage } from "./pdfPage";
import { PdfReadSlot } from "./PdfReadSlot";
import {
  isDataPageContentType,
  isDocumentContentType,
  isPdfPageContentType,
  isReadablePageContentType,
  isSupportedPageContentType,
  WebPageFetcher,
} from "./WebPageFetcher";
import { fetchTransportOrUnavailable, scheduleTimeout, type ConcurrencyLimiter } from "@shared";

type PageTransport = (url: string, init: RequestInit, timeoutMs: number) => Promise<Response>;

export interface DuckDuckGoSearchProviderOptions {
  fetch?: typeof fetch;
  fetchSupportsManualRedirects?: boolean;
  pdfParser?: PdfPageTextParser;
  /** Bounds how many PDFs are read and parsed at once, shared with other providers. */
  pdfReads?: ConcurrencyLimiter;
  searchUrl?: string;
  timeoutMs?: number;
  maxExtractedTextLength?: number;

  defaultResultLimit?: number;

  minRequestIntervalMs?: number;

  maxSearchRetries?: number;

  rateLimitBackoffMs?: number;

  pageFetchIntervalMs?: number;

  pageFetchConcurrency?: number;
  now?: () => Date;
  logger?: PluginRequestLogger;
}

const DEFAULT_SEARCH_URL = "https://html.duckduckgo.com/html/";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_EXTRACTED_TEXT_LENGTH = 12_000;
const DEFAULT_RESULT_LIMIT = 5;
const DEFAULT_MAX_FETCHES = 3;
const HARD_RESULT_LIMIT = 50;
const HARD_MAX_FETCHES = 15;

const SEARCH_RESULT_MAX_RESPONSE_BYTES = 1_048_576;

const DEFAULT_MIN_REQUEST_INTERVAL_MS = 700;
const DEFAULT_MAX_SEARCH_RETRIES = 2;
const RATE_LIMIT_BACKOFF_MS = 1_500;

const DEFAULT_PAGE_FETCH_INTERVAL_MS = 250;
const DEFAULT_PAGE_FETCH_CONCURRENCY = 6;
const PAGE_ACCEPT =
  "text/html,application/xhtml+xml,text/plain,application/json;q=0.8,text/csv;q=0.8";
const PAGE_OR_PDF_ACCEPT = `${PAGE_ACCEPT},application/pdf,application/x-pdf`;

export class DuckDuckGoSearchProvider implements SearchProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly searchUrl: string;
  private readonly timeoutMs: number;
  private readonly maxExtractedTextLength: number;
  private readonly defaultResultLimit: number;
  private readonly minRequestIntervalMs: number;
  private readonly maxSearchRetries: number;
  private readonly rateLimitBackoffMs: number;
  private readonly now: () => Date;
  private readonly logger?: PluginRequestLogger;
  private readonly pdfReads?: ConcurrencyLimiter;
  private requestChain: Promise<void> = Promise.resolve();
  private lastRequestAt = 0;
  private readonly pageThrottle: HostRequestThrottle;
  private readonly pageFetcher: WebPageFetcher;
  private readonly pdfPage?: {
    fetcher: WebPageFetcher;
    parser: PdfPageTextParser;
    acceptContentType: (contentType: string) => boolean;
  };

  constructor(options: DuckDuckGoSearchProviderOptions = {}) {
    this.fetchImpl = fetchTransportOrUnavailable(options.fetch);
    this.searchUrl = options.searchUrl ?? DEFAULT_SEARCH_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxExtractedTextLength =
      options.maxExtractedTextLength ?? DEFAULT_MAX_EXTRACTED_TEXT_LENGTH;
    this.defaultResultLimit = clampPositiveInteger(
      options.defaultResultLimit,
      DEFAULT_RESULT_LIMIT,
      HARD_RESULT_LIMIT,
    );
    this.minRequestIntervalMs = Math.max(
      0,
      options.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS,
    );
    this.maxSearchRetries = Math.max(0, options.maxSearchRetries ?? DEFAULT_MAX_SEARCH_RETRIES);
    this.rateLimitBackoffMs = Math.max(0, options.rateLimitBackoffMs ?? RATE_LIMIT_BACKOFF_MS);
    this.pageThrottle = new HostRequestThrottle({
      perHostIntervalMs: options.pageFetchIntervalMs ?? DEFAULT_PAGE_FETCH_INTERVAL_MS,
      maxConcurrent: options.pageFetchConcurrency ?? DEFAULT_PAGE_FETCH_CONCURRENCY,
    });
    this.pageFetcher = this.createPageFetcher(PAGE_ACCEPT, this.fetchPageWithTimeout);
    if (options.pdfParser) {
      const manualRedirects = options.fetchSupportsManualRedirects ?? options.fetch === undefined;
      this.pdfPage = {
        fetcher: this.createPageFetcher(PAGE_OR_PDF_ACCEPT, this.fetchPageWithTimeout),
        parser: options.pdfParser,
        acceptContentType: (contentType) =>
          isReadablePageContentType(contentType) ||
          (isPdfPageContentType(contentType) &&
            (contentType !== "application/octet-stream" || manualRedirects)),
      };
    }
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger;
    this.pdfReads = options.pdfReads;
  }

  /** Run an outbound request after the chain drains and the min interval elapses. */
  private gate<T>(task: () => Promise<T>): Promise<T> {
    const result = this.requestChain.then(async () => {
      const wait = this.minRequestIntervalMs - (Date.now() - this.lastRequestAt);
      if (wait > 0) await delay(wait);
      this.lastRequestAt = Date.now();
      return task();
    });
    this.requestChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async search(query: string, options: WebSearchOptions = {}): Promise<SearchProviderResult[]> {
    const trimmedQuery = query.trim();

    if (!trimmedQuery) {
      return [];
    }

    try {
      const limit = clampPositiveInteger(options.limit, this.defaultResultLimit, HARD_RESULT_LIMIT);
      const maxFetches = clampNonNegativeInteger(
        options.maxFetches,
        DEFAULT_MAX_FETCHES,
        HARD_MAX_FETCHES,
      );
      const searchHtml = await this.fetchSearchResults(trimmedQuery, options.signal);
      const results = parseDuckDuckGoResults(searchHtml).slice(0, limit);

      return Promise.all(
        results.map(async (result, index) => {
          const fetchedText =
            index < maxFetches ? await this.fetchResultText(result.url, options.signal) : undefined;

          return {
            source: {
              id: `web:${result.url}`,
              kind: "web",
              title: result.title,
              url: result.url,
              snippet: result.snippet,
              retrievedAt: this.now().toISOString(),
              wasContentFetched: fetchedText !== undefined,
            },
            ...(fetchedText ? { extractedText: fetchedText } : {}),
            rank: index + 1,
            query: trimmedQuery,
          };
        }),
      );
    } catch (error) {
      if (error instanceof AttestError) {
        this.logger?.logError(error);
        throw error;
      }

      const wrappedError = new AttestError({
        code: "WEB_SEARCH_FAILED",
        message: "DuckDuckGo search failed.",
        cause: error,
      });
      this.logger?.logError(wrappedError);
      throw wrappedError;
    }
  }

  fetchPage(url: string, options: WebPageFetchOptions = {}): Promise<WebPageFetchResult> {
    return this.readPage(url, options, this.pdfPage?.fetcher ?? this.pageFetcher);
  }

  private createPageFetcher(accept: string, transport: PageTransport): WebPageFetcher {
    return new WebPageFetcher({
      requestPage: (url, timeoutMs, signal) =>
        this.requestPage(url, timeoutMs, signal, accept, transport),
      throttle: this.pageThrottle,
      defaultTimeoutMs: this.timeoutMs,
    });
  }

  private async readPage(
    url: string,
    options: WebPageFetchOptions,
    fetcher: WebPageFetcher,
  ): Promise<WebPageFetchResult> {
    const pdfPage = this.pdfPage;
    const slot = this.pdfReads && new PdfReadSlot(this.pdfReads, options.signal);
    try {
      const raw = await fetcher.fetch(
        url,
        options,
        pdfPage?.acceptContentType ?? isReadablePageContentType,
        true,
        slot &&
          ((contentType) =>
            isPdfPageContentType(contentType) ? slot.acquire() : Promise.resolve()),
      );
      if (!raw.ok) {
        return raw.result;
      }

      const maxContentChars = positiveInteger(options.maxContentChars, this.maxExtractedTextLength);
      return pdfPage && isPdfPageContentType(raw.contentType)
        ? await readFetchedPdfPage(raw, pdfPage.parser, maxContentChars, options.signal, {
            acceptNoText: options.acceptNoText === true,
          })
        : isDataPageContentType(raw.contentType)
          ? readDataPage(raw, maxContentChars)
          : readTextPage(raw, maxContentChars);
    } finally {
      slot?.release();
    }
  }

  async fetchMetadata(
    url: string,
    options: WebPageFetchOptions = {},
  ): Promise<WebPageMetadataResult> {
    const raw = await this.pageFetcher.fetch(url, options, isSupportedPageContentType, true);
    if (!raw.ok) {
      return raw.result;
    }
    if (raw.contentType === "text/plain") {
      return { ok: true, url: raw.url, finalUrl: raw.finalUrl, metadata: {} };
    }
    return {
      ok: true,
      url: raw.url,
      finalUrl: raw.finalUrl,
      metadata: extractPageMetadata(raw.rawText),
    };
  }

  async fetchDocument(
    url: string,
    options: WebPageFetchOptions = {},
  ): Promise<WebDocumentFetchResult> {
    const raw = await this.pageFetcher.fetch(url, options, isDocumentContentType);
    if (!raw.ok) {
      return raw.result;
    }
    return {
      ok: true,
      url: raw.url,
      finalUrl: raw.finalUrl,
      data: raw.bytes,
      contentType: raw.contentType,
      ...(raw.contentDisposition ? { contentDisposition: raw.contentDisposition } : {}),
      bytes: raw.byteLength,
      redirects: raw.redirects,
    };
  }

  private async fetchSearchResults(query: string, signal?: AbortSignal): Promise<string> {
    const url = new URL(this.searchUrl);
    url.searchParams.set("q", query);

    for (let attempt = 0; ; attempt += 1) {
      const response = await this.request(url.toString(), signal);

      if (response.ok) {
        const html = await response.text();
        if (isDuckDuckGoChallengePage(html)) {
          throw new AttestError({
            code: "WEB_SEARCH_FAILED",
            message:
              "DuckDuckGo served an anti-bot challenge instead of results. Enable another web source or retry later.",
            details: { sourceId: "duckduckgo", reason: "blocked", status: response.status },
          });
        }
        return html;
      }

      if (isRateLimited(response.status) && attempt < this.maxSearchRetries) {
        await response.body?.cancel().catch(() => undefined);
        await delay(this.rateLimitBackoffMs * (attempt + 1));
        continue;
      }

      throw new AttestError({
        code: "WEB_SEARCH_FAILED",
        message: `DuckDuckGo returned HTTP ${response.status}.`,
        details: { status: response.status },
      });
    }
  }

  /**
   * Result pages go through the per-host throttle rather than the DuckDuckGo
   * request gate, so they load in parallel instead of queueing behind the
   * search interval. A failed page is skipped silently, as before.
   */
  private async fetchResultText(url: string, signal?: AbortSignal): Promise<string | undefined> {
    let raw: Awaited<ReturnType<WebPageFetcher["fetch"]>>;

    try {
      raw = await this.pageFetcher.fetch(
        url,
        { maxResponseBytes: SEARCH_RESULT_MAX_RESPONSE_BYTES, ...(signal ? { signal } : {}) },
        isSearchResultContentType,
        true,
      );
    } catch {
      return undefined;
    }

    if (!raw.ok) {
      return undefined;
    }

    const text = extractReadableText(raw.rawText, this.maxExtractedTextLength);
    return text.length > 0 ? text : undefined;
  }

  private request(url: string, signal?: AbortSignal): Promise<Response> {
    return this.gate(async () => {
      const abort = linkAbortSignal(this.timeoutMs, signal);
      const context = {
        url,
        method: "GET",
        headers: {
          accept: "text/html,application/xhtml+xml",
        },
      };

      try {
        this.logger?.logRequest(context);
        const fetchImpl = this.fetchImpl;
        const response = await fetchImpl(url, {
          method: "GET",
          headers: context.headers,
          signal: abort.signal,
        });
        this.logger?.logResponse({
          ...context,
          status: response.status,
          statusText: response.statusText,
        });
        return response;
      } catch (error) {
        this.logger?.logError(error, context);
        throw error;
      } finally {
        abort.release();
      }
    });
  }

  private async requestPage(
    url: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    accept: string,
    transport: PageTransport,
  ): Promise<Response> {
    const context = {
      url,
      method: "GET",
      headers: { accept },
    };

    this.logger?.logRequest(context);
    const response = await transport(
      url,
      {
        method: "GET",
        headers: context.headers,
        redirect: "manual",
        signal,
      },
      timeoutMs,
    );
    this.logger?.logResponse({
      ...context,
      status: response.status,
      statusText: response.statusText,
    });
    return response;
  }

  private readonly fetchPageWithTimeout: PageTransport = async (url, init, timeoutMs) => {
    const abort = linkAbortSignal(timeoutMs, init.signal ?? undefined);
    try {
      return await this.fetchImpl(url, { ...init, signal: abort.signal });
    } finally {
      abort.release();
    }
  };
}

/**
 * Abort an outbound request when its timeout elapses or when the caller
 * abandons the turn. `release` clears the timer and the caller subscription.
 */
function linkAbortSignal(
  timeoutMs: number,
  external: AbortSignal | undefined,
): { signal: AbortSignal; release: () => void } {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = scheduleTimeout(abort, timeoutMs);

  if (external?.aborted === true) {
    abort();
  } else {
    external?.addEventListener("abort", abort);
  }

  return {
    signal: controller.signal,
    release: () => {
      timeout.cancel();
      external?.removeEventListener("abort", abort);
    },
  };
}

function isSearchResultContentType(contentType: string): boolean {
  return contentType === "" || contentType === "text/html";
}

function clampPositiveInteger(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(1, Math.min(Math.floor(value), max));
}

function clampNonNegativeInteger(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(0, Math.min(Math.floor(value), max));
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => scheduleTimeout(resolve, ms));
}

function isRateLimited(status: number): boolean {
  return status === 429 || status === 503 || status === 202;
}
