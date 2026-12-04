import type {
  PageCache,
  SearchProvider,
  WebPageFetchFailure,
  WebPageFetchSuccess,
} from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { EvidenceRegistry } from "@application/sources";
import { ToolError, ToolExecution, toolFailure } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import {
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_HEAD_CHARS,
  PAGE_INLINE_CHARS,
  PAGE_OUTLINE_ENTRIES,
  pageFingerprint,
  pageOutline,
  type PageOutlineEntry,
} from "@core/web";

export interface FetchWebPageOutput {
  resultId: string;
  evidenceId: string;
  url: string;
  finalUrl: string;
  content?: string;
  totalChars: number;
  head?: string;
  outline?: PageOutlineEntry[];
  hint?: string;
  contentType: string;
  truncated: boolean;
  origin?: "search-provider";
  directFetchError?: string;

  imageIds?: string[];
  untrustedEvidence: true;
}

export const DEFAULT_FETCH_OPTIONS = {
  timeoutMs: 30_000,
  maxResponseBytes: 4_194_304,
  maxContentChars: 16_000,
  maxRedirects: 5,
} as const;

const MIN_RESPONSE_BYTES = 1_048_576;

const BATCH_RESPONSE_BYTES = 10_485_760;
const CACHED_RESPONSE_BYTES = 16_777_216;
const CACHED_BATCH_RESPONSE_BYTES = 33_554_432;
const METADATA_CHARS = 200;
const LARGE_PAGE_HINT = "Large page: use find_in_pages and read_page_range to read it.";
const PROVIDER_PAGE_HINT =
  "Text supplied by the search provider because the page could not be fetched; it may be incomplete.";
const NO_PROVIDER_FALLBACK = new Set([
  "unsafe-web-url",
  "web-fetch-resource-restricted",
  "web-fetch-cancelled",
]);

type FetchedPage = Pick<
  WebPageFetchSuccess,
  "ok" | "finalUrl" | "content" | "contentType" | "truncated" | "pageImages"
>;

/**
 * Per-page download ceiling for a batch of `pageCount` parallel fetches. One page
 * may use the full budget; a large batch is trimmed so the bytes in flight stay
 * bounded regardless of how many pages the model requested at once.
 */
export function responseBytesForBatch(pageCount: number, cached = false): number {
  const share = Math.floor(
    (cached ? CACHED_BATCH_RESPONSE_BYTES : BATCH_RESPONSE_BYTES) / Math.max(1, pageCount),
  );
  return Math.min(
    cached ? CACHED_RESPONSE_BYTES : DEFAULT_FETCH_OPTIONS.maxResponseBytes,
    Math.max(MIN_RESPONSE_BYTES, share),
  );
}

export interface FetchRegisteredWebPageDeps {
  provider: SearchProvider;
  evidence: EvidenceRegistry;
  pageCache?: PageCache;

  artifacts?: {
    register(candidates: readonly ImageCandidate[]): ReadonlyArray<{ handle: string }>;
  };
}

/**
 * Fetch and register the page behind a known resultId. With a page cache the whole page is stored
 * there and a page longer than the inline threshold returns only its size, outline and head; an
 * explicit `maxContentChars` (fetch_web_section) always returns that much of the text instead. An
 * `outputBudget` bounds the serialized result of this page: a page that does not fit it inline is
 * answered with a shortened head and outline.
 */
export async function fetchRegisteredWebPage(
  deps: FetchRegisteredWebPageDeps,
  resultId: string,
  callId: string,
  maxContentChars?: number,
  maxResponseBytes?: number,
  signal?: AbortSignal,
  outputBudget?: number,
): Promise<ToolExecution<FetchWebPageOutput>> {
  if (signal?.aborted) {
    return webPageCancelledFailure();
  }
  const registered = deps.evidence.resolveWebResult(resultId);
  if (!registered) {
    return toolFailure("unknown-web-result", "The web result is not registered for this answer.");
  }
  const safeUrl = validatePublicWebUrl(registered.canonicalUrl);
  if (!safeUrl.ok) {
    return toolFailure("unsafe-web-url", "The registered web URL is not allowed.");
  }
  if (!deps.provider.fetchPage) {
    return toolFailure("web-fetch-unsupported", "The web provider cannot fetch pages.");
  }

  const release = deps.evidence.reserveWebPage?.(resultId);
  if (release === null) return webPageCapacityFailure();

  try {
    let result: FetchedPage | WebPageFetchFailure;
    try {
      result = await deps.provider.fetchPage(safeUrl.url, {
        ...DEFAULT_FETCH_OPTIONS,
        maxContentChars: deps.pageCache
          ? deps.pageCache.maxPageChars
          : (maxContentChars ?? DEFAULT_FETCH_OPTIONS.maxContentChars),
        maxResponseBytes:
          maxResponseBytes ?? responseBytesForBatch(1, deps.pageCache !== undefined),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted || (error as { name?: unknown } | null)?.name === "AbortError") {
        return webPageCancelledFailure();
      }
      result = {
        ok: false,
        error: { code: "web-fetch-failed", message: "Page fetch failed.", retryable: true },
      };
    }
    if (signal?.aborted) {
      return webPageCancelledFailure();
    }
    if (
      !result ||
      typeof result !== "object" ||
      typeof result.ok !== "boolean" ||
      (!result.ok && typeof result.error?.code !== "string")
    ) {
      return toolFailure("web-fetch-invalid-response", "Page fetch returned an invalid response.");
    }
    let providerOrigin: Pick<FetchWebPageOutput, "origin" | "directFetchError"> | undefined;
    if (!result.ok) {
      if (!registered.providerText || blocksProviderFallback(result.error)) return result;
      providerOrigin = { origin: "search-provider", directFetchError: result.error.code };
      result = {
        ok: true,
        finalUrl: registered.canonicalUrl,
        content: registered.providerText,
        contentType: "text/plain",
        truncated: true,
      };
    }
    const finalUrl = validatePublicWebUrl(result.finalUrl);
    if (
      !finalUrl.ok ||
      typeof result.content !== "string" ||
      typeof result.contentType !== "string" ||
      typeof result.truncated !== "boolean"
    ) {
      return toolFailure("web-fetch-invalid-response", "Page fetch returned unsafe metadata.");
    }

    const imageIds =
      deps.artifacts && Array.isArray(result.pageImages)
        ? deps.artifacts.register(result.pageImages).map((entry) => entry.handle)
        : [];

    const cap = maxContentChars ?? DEFAULT_FETCH_OPTIONS.maxContentChars;
    const totalChars = result.content.length;
    const version = pageFingerprint(result.content);
    deps.pageCache?.put({
      evidenceId: registered.evidenceId,
      url: registered.canonicalUrl,
      finalUrl: finalUrl.url,
      title: registered.source.title,
      snippet: registered.source.snippet,
      contentType: result.contentType,
      text: result.content,
      truncated: result.truncated,
      version,
    });
    const metadataChars =
      METADATA_CHARS +
      registered.canonicalUrl.length +
      finalUrl.url.length +
      (providerOrigin ? JSON.stringify(providerOrigin).length : 0);
    const room =
      outputBudget === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, outputBudget - metadataChars);
    const providerHint = providerOrigin ? PROVIDER_PAGE_HINT : "";
    const compact =
      deps.pageCache !== undefined &&
      maxContentChars === undefined &&
      totalChars > Math.min(PAGE_INLINE_CHARS, room - providerHint.length);
    const content = result.content.slice(0, compact ? PAGE_EVIDENCE_HEAD_CHARS : cap);
    const truncated = result.truncated || (!compact && content.length < totalChars);
    if (signal?.aborted) return webPageCancelledFailure();
    deps.evidence.upgradeWebPage(resultId, {
      content,
      finalUrl: finalUrl.url,
      truncated,
      callId,
      version,
    });

    return {
      ok: true,
      value: {
        resultId,
        evidenceId: registered.evidenceId,
        url: registered.canonicalUrl,
        finalUrl: finalUrl.url,
        totalChars,
        ...(compact
          ? compactView(
              result.content,
              room,
              providerHint ? `${providerHint} ${LARGE_PAGE_HINT}` : LARGE_PAGE_HINT,
            )
          : { content, ...(providerHint ? { hint: providerHint } : {}) }),
        ...providerOrigin,
        contentType: result.contentType,
        truncated,
        ...(imageIds.length > 0 ? { imageIds } : {}),
        untrustedEvidence: true,
      },
    };
  } finally {
    release?.();
  }
}

function blocksProviderFallback(error: ToolError): boolean {
  return (
    NO_PROVIDER_FALLBACK.has(error.code) ||
    (error.code === "web-fetch-redirect" && typeof error.details?.reason === "string")
  );
}

export function webPageCancelledFailure() {
  return toolFailure("web-fetch-cancelled", "Page fetch was cancelled.", false);
}

export function webPageCapacityFailure() {
  return toolFailure(
    "web-result-capacity",
    "Too many web results registered for this answer. Results returned by earlier searches remain usable and citable — synthesize the answer from the evidence you already have instead of fetching more pages.",
  );
}

/**
 * Builds the head, outline and hint of a page too large to return whole, shortened until their
 * serialized size fits the room left for the page.
 */
function compactView(
  text: string,
  room: number,
  hint: string,
): Pick<FetchWebPageOutput, "head" | "outline" | "hint"> {
  const hintChars = hint.length + 40;
  const head = text.slice(0, Math.min(PAGE_HEAD_CHARS, Math.max(0, Math.floor(room / 3))));
  const outline = pageOutline(text, PAGE_OUTLINE_ENTRIES);
  while (outline.length > 0 && JSON.stringify(outline).length + head.length + hintChars > room) {
    outline.pop();
  }
  return { head, outline, hint };
}
