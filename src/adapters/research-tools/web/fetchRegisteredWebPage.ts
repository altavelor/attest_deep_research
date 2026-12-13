import type {
  PageCache,
  PageExtractor,
  SearchProvider,
  WebPageFetchFailure,
  WebPageFetchOptions,
  WebPageFetchSuccess,
} from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { EvidenceRegistry } from "@application/sources";
import { pageFetchSafety } from "@application/web";
import { safeWebFetchError, ToolExecution, toolFailure } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import {
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_HEAD_CHARS,
  PAGE_INLINE_CHARS,
  PAGE_OUTLINE_ENTRIES,
  pageFingerprint,
  pageOutline,
  type PageExtract,
  type PageOutlineEntry,
} from "@core/web";
import type { ConcurrencyLimiter } from "@shared";
import { extractForTask } from "./extractForTask";

export type TaskReadOutcome = "extracts" | "fallback" | "whole";

export interface FetchWebPageOutput {
  resultId: string;
  evidenceId: string;
  url: string;
  finalUrl: string;
  content?: string;
  totalChars: number;
  head?: string;
  outline?: PageOutlineEntry[];
  extracts?: PageExtract[];
  hint?: string;
  taskRead?: TaskReadOutcome;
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
  maxContentChars: PAGE_INLINE_CHARS,
  maxRedirects: 5,
} as const;

const MIN_RESPONSE_BYTES = 1_048_576;

const BATCH_RESPONSE_BYTES = 10_485_760;
const CACHED_RESPONSE_BYTES = 16_777_216;
const CACHED_BATCH_RESPONSE_BYTES = 33_554_432;
const METADATA_CHARS = 200;
const LARGE_PAGE_HINT = "Large page: use find_in_pages and read_page_range to read it.";
const EXTRACTS_HINT =
  "Verbatim passages that answer the task; fetch without `task` to read the page.";
const EXTRACTS_CACHED_HINT =
  "Verbatim passages that answer the task; read_page_range reads around one.";
const WHOLE_PAGE_HINT = "The page is short enough to be returned whole, so `task` was not needed.";
const PROVIDER_PAGE_HINT =
  "Text supplied by the search provider because the page could not be fetched; it may be incomplete.";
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
  pageExtractor?: PageExtractor;

  artifacts?: {
    register(candidates: readonly ImageCandidate[]): ReadonlyArray<{ handle: string }>;
  };
}

export interface PageTaskRead {
  task: string;
  maxExtracts: number;
  limiter?: ConcurrencyLimiter;
}

/**
 * Fetch and register the page behind a known resultId. With a page cache the whole page is stored
 * there and a page longer than the inline threshold returns only its size, outline and head; an
 * explicit `maxContentChars` (fetch_web_section) always returns that much of the text instead. An
 * `outputBudget` bounds the serialized result of this page: a page that does not fit it inline is
 * answered with a shortened head and outline. With a `taskRead` the page is registered the same
 * way but the result holds only the verbatim extracts that answer the task, which count as read
 * text of the page; when no extract can be had the usual result carries a hint saying so. A
 * `fetchTiming` replaces the default page timeout.
 */
export async function fetchRegisteredWebPage(
  deps: FetchRegisteredWebPageDeps,
  resultId: string,
  callId: string,
  maxContentChars?: number,
  maxResponseBytes?: number,
  signal?: AbortSignal,
  outputBudget?: number,
  taskRead?: PageTaskRead,
  fetchTiming?: Pick<WebPageFetchOptions, "timeoutMs" | "totalTimeoutMs">,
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
  const pageCache = maxContentChars === undefined ? deps.pageCache : undefined;
  const cap = maxContentChars ?? DEFAULT_FETCH_OPTIONS.maxContentChars;
  const fetchCap = pageCache?.maxPageChars ?? cap;

  try {
    let result: FetchedPage | WebPageFetchFailure;
    try {
      result = await deps.provider.fetchPage(safeUrl.url, {
        ...DEFAULT_FETCH_OPTIONS,
        ...fetchTiming,
        maxContentChars: fetchCap,
        maxResponseBytes: maxResponseBytes ?? responseBytesForBatch(1, pageCache !== undefined),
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
      if (pageFetchSafety(result)) return result;
      const current = deps.evidence.resolveWebResult(resultId);
      const cached = deps.pageCache?.get(registered.evidenceId);
      if (!current?.providerText || current.pageOrigin === "direct" || (cached && !cached.origin)) {
        return result;
      }
      providerOrigin = {
        origin: "search-provider",
        directFetchError: safeWebFetchError(result.error.code),
      };
      result = {
        ok: true,
        finalUrl: registered.canonicalUrl,
        content: current.providerText.slice(0, fetchCap),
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

    const totalChars = result.content.length;
    const version = pageFingerprint(result.content);
    const metadataChars =
      METADATA_CHARS +
      registered.canonicalUrl.length +
      finalUrl.url.length +
      (providerOrigin ? JSON.stringify(providerOrigin).length : 0);
    const room =
      outputBudget === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, outputBudget - metadataChars);
    const isCompact = (notice: string): boolean =>
      pageCache !== undefined && totalChars > Math.min(PAGE_INLINE_CHARS, room - notice.length);
    const joinHints = (...hints: string[]): string => hints.filter(Boolean).join(" ");
    const providerHint = providerOrigin ? PROVIDER_PAGE_HINT : "";
    const returnedWhole =
      taskRead !== undefined &&
      totalChars <= cap &&
      !result.truncated &&
      !isCompact(joinHints(WHOLE_PAGE_HINT, providerHint));

    const extract = (read: PageTaskRead) => () =>
      extractForTask({
        extractor: deps.pageExtractor,
        task: read.task,
        text: result.content,
        maxExtracts: read.maxExtracts,
        ...(signal ? { signal } : {}),
      });
    const extraction =
      taskRead && !returnedWhole
        ? await (taskRead.limiter ? taskRead.limiter.run(extract(taskRead)) : extract(taskRead)())
        : undefined;
    if (extraction?.kind === "cancelled") return webPageCancelledFailure();
    const extracts = extraction?.kind === "extracts" ? extraction.extracts : undefined;
    const taskHint = returnedWhole
      ? WHOLE_PAGE_HINT
      : extraction?.kind === "fallback"
        ? extraction.hint
        : "";
    const taskOutcome: TaskReadOutcome | undefined = returnedWhole
      ? "whole"
      : extraction?.kind === "fallback"
        ? "fallback"
        : extracts
          ? "extracts"
          : undefined;
    const taskField = taskOutcome ? { taskRead: taskOutcome } : {};

    const imageIds =
      !extracts && deps.artifacts && Array.isArray(result.pageImages)
        ? deps.artifacts.register(result.pageImages).map((entry) => entry.handle)
        : [];

    const noticeHint = joinHints(taskHint, providerHint);
    const compact = isCompact(noticeHint);
    const content = extracts
      ? ""
      : result.content.slice(0, compact ? PAGE_EVIDENCE_HEAD_CHARS : cap);
    const truncated = result.truncated || (!extracts && !compact && content.length < totalChars);
    if (signal?.aborted) return webPageCancelledFailure();
    deps.evidence.upgradeWebPage(resultId, {
      content,
      finalUrl: finalUrl.url,
      truncated,
      callId,
      version,
      ...(providerOrigin?.origin ? { origin: providerOrigin.origin } : {}),
    });
    const staleProviderCache =
      !pageCache && !providerOrigin && deps.pageCache?.get(registered.evidenceId)?.origin
        ? deps.pageCache
        : undefined;
    const cacheToWrite = pageCache ?? staleProviderCache;
    if (staleProviderCache?.remove) {
      staleProviderCache.remove(registered.evidenceId);
    } else if (cacheToWrite) {
      const text = staleProviderCache
        ? result.content.slice(0, staleProviderCache.maxPageChars)
        : result.content;
      cacheToWrite.put({
        evidenceId: registered.evidenceId,
        url: registered.canonicalUrl,
        finalUrl: finalUrl.url,
        title: registered.source.title,
        snippet: registered.source.snippet,
        contentType: result.contentType,
        text,
        truncated: result.truncated || text.length < totalChars,
        version,
        ...(providerOrigin?.origin ? { origin: providerOrigin.origin } : {}),
      });
    }

    if (extracts) {
      return {
        ok: true,
        ...(providerOrigin ? { diagnostic: providerOrigin } : {}),
        value: {
          resultId,
          evidenceId: registered.evidenceId,
          url: registered.canonicalUrl,
          finalUrl: finalUrl.url,
          totalChars,
          extracts: deps.evidence.addWebPassages(resultId, extracts, callId).slice(),
          hint: pageCache ? EXTRACTS_CACHED_HINT : EXTRACTS_HINT,
          ...taskField,
          ...providerOrigin,
          contentType: result.contentType,
          truncated,
          untrustedEvidence: true,
        },
      };
    }

    return {
      ok: true,
      ...(providerOrigin ? { diagnostic: providerOrigin } : {}),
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
              noticeHint ? `${noticeHint} ${LARGE_PAGE_HINT}` : LARGE_PAGE_HINT,
            )
          : { content, ...(noticeHint ? { hint: noticeHint } : {}) }),
        ...taskField,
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
