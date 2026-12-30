import type { PageLink } from "@core/web";
import { WebSourceReference } from "@core/model";
import type { ImageCandidate } from "@core/media";
import type { PdfPageInfo } from "@core/chat/chatWebPage";
import { ToolError } from "@core/agent";
import type {
  WebBatchQuery,
  WebSelectionMode,
  WebQueryIntent,
  WebQueryLanguage,
  WebQuery,
  WebQueryRecency,
  WebSearchStage,
  WebSourceActivation,
  WebSourceDescriptor,
} from "@core/web";
import type { WebRequestTotals, WebSourceSelectionDiagnostics } from "@core/diagnostics";

export type { WebBatchQuery };

export interface SearchProviderResult {
  source: WebSourceReference;
  extractedText?: string;
  rank: number;
  query: string;
}

export interface WebBatchOutcome {
  query: string;
  results: SearchProviderResult[];
  failed: boolean;
}

export interface WebRequestMeter {
  recordSearch(): void;
  recordRequest(sourceId: string, outcome: "queried" | "failed" | "cached"): void;
  noteUrls(urls: readonly string[]): number;
  totals(): WebRequestTotals;
}

export interface WebSearchOptions {
  limit?: number;
  maxFetches?: number;
  timeoutMs?: number;

  signal?: AbortSignal;

  intent?: WebQueryIntent;

  recency?: WebQueryRecency;

  language?: WebQueryLanguage;

  structured?: WebQuery;

  mode?: WebSelectionMode;

  perSourceLimit?: number;

  deadlineMs?: number;

  maxConcurrentSources?: number;

  stage?: WebSearchStage;

  allowedHosts?: readonly string[];

  mergeFacets?: boolean;

  budgetSpent?: boolean;

  meter?: WebRequestMeter;

  onSourceSelection?: (diagnostics: WebSourceSelectionDiagnostics) => void;
}

export interface WebPageFetchOptions {
  timeoutMs?: number;
  totalTimeoutMs?: number;
  signal?: AbortSignal;
  maxResponseBytes?: number;
  /** Replaces `maxResponseBytes` for a PDF response, whose bytes cannot be cut short. */
  maxPdfResponseBytes?: number;
  /** Accepts a PDF without a text layer, read as pages for a picture instead of failing. */
  acceptNoText?: boolean;
  maxContentChars?: number;
  maxRedirects?: number;
}

export interface WebPageFetchSuccess {
  ok: true;
  url: string;
  finalUrl: string;
  content: string;
  contentType: string;
  bytes: number;
  truncated: boolean;
  redirects: string[];

  pageImages?: ImageCandidate[];
  pageLinks?: PageLink[];
  pdf?: PdfPageInfo;
}

export interface WebPageFetchFailure {
  ok: false;
  error: ToolError;
  safety?: WebPageFetchSafety;
}

export type WebPageFetchSafety =
  "unsafe-web-url" | "web-fetch-resource-restricted" | "web-fetch-cancelled";

export type WebPageFetchResult = WebPageFetchSuccess | WebPageFetchFailure;

export interface WebPageMetadata {
  title?: string;
  description?: string;
  siteName?: string;
  author?: string;
  publishedTime?: string;
  language?: string;
  canonicalUrl?: string;
}

export interface WebPageMetadataSuccess {
  ok: true;
  url: string;
  finalUrl: string;
  metadata: WebPageMetadata;
}

export type WebPageMetadataResult = WebPageMetadataSuccess | WebPageFetchFailure;

export interface WebDocumentFetchSuccess {
  ok: true;
  url: string;
  finalUrl: string;
  data: Uint8Array;
  contentType: string;

  contentDisposition?: string;
  bytes: number;
  redirects: string[];
}

export type WebDocumentFetchResult = WebDocumentFetchSuccess | WebPageFetchFailure;

export interface SearchProvider {
  search(query: string, options?: WebSearchOptions): Promise<SearchProviderResult[]>;

  searchBatch?(
    queries: readonly WebBatchQuery[],
    options?: WebSearchOptions,
  ): Promise<WebBatchOutcome[]>;

  searchSourceLabels?(query: string, options?: WebSearchOptions): readonly string[];
  fetchPage?: (url: string, options?: WebPageFetchOptions) => Promise<WebPageFetchResult>;

  fetchMetadata?(url: string, options?: WebPageFetchOptions): Promise<WebPageMetadataResult>;

  fetchDocument?(url: string, options?: WebPageFetchOptions): Promise<WebDocumentFetchResult>;

  scoped?(): SearchProvider;

  requestTotals?(): WebRequestTotals;
}

export type WebPageReader = Pick<SearchProvider, "fetchPage" | "fetchMetadata">;

export interface WebSearchSource extends SearchProvider {
  descriptor: WebSourceDescriptor;

  activation: WebSourceActivation;

  cacheFingerprint?(): string;

  keepsEveryAlternative?(options: WebSearchOptions): boolean;
}

export interface WebSourceRegistry {
  enabledSources(): WebSearchSource[];
}

export interface PageFetchProvider {
  id: string;
  fetchPage(url: string, options?: WebPageFetchOptions): Promise<WebPageFetchResult>;
}
