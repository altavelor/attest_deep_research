import { linkChatWebPageRead } from "@adapters/chat-web";
import type { PageExtractor, WebPageFetchOptions } from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { ToolExecution, toolFailure } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import {
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_HEAD_CHARS,
  PAGE_INLINE_CHARS,
  PAGE_OUTLINE_ENTRIES,
  hostAllowed,
  pageOutline,
  type PageExtract,
  type PageOutlineEntry,
} from "@core/web";
import type { ConcurrencyLimiter } from "@shared";
import { extractForTask } from "./extractForTask";
import {
  loadRegisteredWebPage,
  restrictedPageFailure,
  webPageCancelledFailure,
  type RegisteredPageDeps,
} from "./loadRegisteredWebPage";

export { webPageCancelledFailure };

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

export interface FetchRegisteredWebPageDeps extends RegisteredPageDeps {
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
 * Fetch and register the page behind a known resultId. With a chat store the whole page is saved and a page longer than the inline threshold returns only its size, outline and head; an
 * explicit `maxContentChars` (fetch_web_section) requests text to rank. An
 * `outputBudget` bounds the serialized result of this page: a page that does not fit it inline is
 * answered with a shortened head and outline. With a `taskRead` the page is registered the same
 * way but the result holds only the verbatim extracts that answer the task, which count as read
 * text of the page; when no extract can be had the usual result carries a hint saying so. A
 * `fetchTiming` replaces the default page timeout.
 */
export async function fetchRegisteredWebPage(
  deps: FetchRegisteredWebPageDeps & { onEvidenceVersion?(version: string): void },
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
  if (!hostAllowed(safeUrl.url, deps.pageHosts ?? [])) return restrictedPageFailure();

  const release = deps.evidence.reserveWebPage?.(resultId);
  if (release === null) return webPageCapacityFailure();
  const { webPages } = deps;
  const cap = maxContentChars ?? DEFAULT_FETCH_OPTIONS.maxContentChars;
  const linked = webPages && linkChatWebPageRead(webPages, registered.evidenceId, signal);
  const fetchSignal = linked?.signal ?? signal;

  try {
    const result = await loadRegisteredWebPage(deps, registered, {
      ...DEFAULT_FETCH_OPTIONS,
      ...fetchTiming,
      maxContentChars: webPages?.maxPageChars ?? cap,
      maxResponseBytes: maxResponseBytes ?? responseBytesForBatch(1, webPages !== undefined),
      ...(fetchSignal ? { signal: fetchSignal } : {}),
    });
    if (fetchSignal?.aborted) return webPageCancelledFailure();
    if (!result.ok) return result;
    const { finalUrl, version, providerOrigin } = result;
    const totalChars = result.content.length;
    const metadataChars =
      METADATA_CHARS +
      registered.canonicalUrl.length +
      finalUrl.length +
      (providerOrigin ? JSON.stringify(providerOrigin).length : 0);
    const room =
      outputBudget === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, outputBudget - metadataChars);
    const isCompact = (notice: string): boolean =>
      webPages !== undefined &&
      maxContentChars === undefined &&
      totalChars > Math.min(PAGE_INLINE_CHARS, room - notice.length);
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
        ...(fetchSignal ? { signal: fetchSignal } : {}),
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
    const rankStoredText = webPages !== undefined && maxContentChars !== undefined;
    const content = extracts
      ? ""
      : rankStoredText
        ? result.content
        : result.content.slice(0, compact ? PAGE_EVIDENCE_HEAD_CHARS : cap);
    const truncated = result.truncated || (!extracts && !compact && content.length < totalChars);
    if (fetchSignal?.aborted) return webPageCancelledFailure();
    deps.evidence.upgradeWebPage(resultId, {
      content:
        rankStoredText && totalChars > PAGE_INLINE_CHARS
          ? content.slice(0, PAGE_EVIDENCE_HEAD_CHARS)
          : content,
      finalUrl,
      truncated,
      callId,
      version,
      ...(providerOrigin?.origin ? { origin: providerOrigin.origin } : {}),
    });
    deps.onEvidenceVersion?.(version);
    if (extracts) {
      return {
        ok: true,
        ...(providerOrigin ? { diagnostic: providerOrigin } : {}),
        value: {
          resultId,
          evidenceId: registered.evidenceId,
          url: registered.canonicalUrl,
          finalUrl,
          totalChars,
          extracts: deps.evidence.addWebPassages(resultId, extracts, callId).slice(),
          hint: webPages ? EXTRACTS_CACHED_HINT : EXTRACTS_HINT,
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
        finalUrl,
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
    linked?.dispose();
    release?.();
  }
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
