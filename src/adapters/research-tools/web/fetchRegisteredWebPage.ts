import { linkChatWebPageRead } from "@adapters/chat-web";
import type { PageExtractor, WebPageFetchOptions } from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { ToolExecution, toolFailure } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import {
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_INLINE_CHARS,
  hostAllowed,
  type PageExtract,
  type PageOutlineEntry,
} from "@core/web";
import type { ConcurrencyLimiter } from "@shared";
import { extractForTask } from "./extractForTask";
import { indexPage } from "./indexPage";
import { compactView, fittedOutline } from "./pageViews";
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
const INDEXED_LARGE_PAGE_HINT = "Large page: use search_index and read_index_chunk to read it.";
const OUTLINE_HINT =
  "The page is indexed. Read it with search_index, or with read_index_chunk and this resultId as chunkId.";
const EXTRACTS_HINT = "Verbatim passages that answer the task; read_page_range reads around one.";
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

/** Fetches a page, registers the text as evidence and returns the view that fits the tool call. */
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
    const { finalUrl, version, providerOrigin, storedAt } = result;
    const task = taskRead?.task;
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
    const wholeHint = joinHints(WHOLE_PAGE_HINT, providerHint);
    const returnedWhole =
      Boolean(task) &&
      totalChars <= cap &&
      !result.truncated &&
      !isCompact(wholeHint) &&
      (!webPages || JSON.stringify(result.content).length + wholeHint.length <= room);
    const readThroughIndex =
      webPages && !webPages.direct && maxContentChars === undefined
        ? await indexPage(
            webPages,
            registered.evidenceId,
            { url: registered.canonicalUrl, finalUrl, hosts: deps.pageHosts },
            version,
            fetchSignal,
          )
        : false;
    if (fetchSignal?.aborted) return webPageCancelledFailure();

    const base = {
      resultId,
      evidenceId: registered.evidenceId,
      url: registered.canonicalUrl,
      finalUrl,
      totalChars,
      ...providerOrigin,
      contentType: result.contentType,
      untrustedEvidence: true as const,
    };
    const diagnostic = providerOrigin ? { diagnostic: providerOrigin } : {};
    const registerImages = (): { imageIds?: string[] } => {
      const imageIds =
        deps.artifacts && Array.isArray(result.pageImages)
          ? deps.artifacts.register(result.pageImages).map((entry) => entry.handle)
          : [];
      return imageIds.length > 0 ? { imageIds } : {};
    };

    if (readThroughIndex) {
      deps.evidence.commitWebPage?.(resultId);
      const media = registerImages();
      const hint = joinHints(OUTLINE_HINT, providerHint);
      const used = JSON.stringify({ ok: true, ...base, ...media, truncated: true }).length;
      const outlineRoom =
        outputBudget === undefined ? Number.POSITIVE_INFINITY : outputBudget - used;
      const outline = fittedOutline(result.content, outlineRoom, hint);
      return {
        ok: true,
        ...diagnostic,
        value: { ...base, truncated: result.truncated, outline, hint, ...media },
      };
    }

    const extract = (read: PageTaskRead) => () =>
      extractForTask({
        extractor: deps.pageExtractor,
        task: read.task,
        text: result.content,
        maxExtracts: read.maxExtracts,
        ...(fetchSignal ? { signal: fetchSignal } : {}),
      });
    const extraction =
      taskRead && !returnedWhole && (!webPages || webPages.direct)
        ? await (taskRead.limiter ? taskRead.limiter.run(extract(taskRead)) : extract(taskRead)())
        : undefined;
    if (extraction?.kind === "cancelled") return webPageCancelledFailure();
    const extracts = extraction?.kind === "extracts" ? extraction.extracts : undefined;

    const taskHint = returnedWhole
      ? WHOLE_PAGE_HINT
      : extraction?.kind === "fallback"
        ? extraction.hint
        : "";
    const noticeHint = joinHints(taskHint, providerHint);
    const compact = isCompact(noticeHint);
    const rankStoredText = webPages !== undefined && maxContentChars !== undefined;
    const content = extracts
      ? ""
      : rankStoredText
        ? result.content
        : result.content.slice(0, compact ? PAGE_EVIDENCE_HEAD_CHARS : cap);
    const truncated = result.truncated || (!extracts && !compact && content.length < totalChars);
    deps.evidence.upgradeWebPage(resultId, {
      content:
        rankStoredText && totalChars > PAGE_INLINE_CHARS
          ? content.slice(0, PAGE_EVIDENCE_HEAD_CHARS)
          : content,
      finalUrl,
      truncated,
      callId,
      version,
      storedAt,
      ...(providerOrigin?.origin ? { origin: providerOrigin.origin } : {}),
    });
    deps.onEvidenceVersion?.(version);

    if (extracts) {
      return {
        ok: true,
        ...diagnostic,
        value: {
          ...base,
          truncated,
          extracts: deps.evidence.addWebPassages(resultId, extracts, callId).slice(),
          hint: joinHints(EXTRACTS_HINT, providerHint),
          taskRead: "extracts",
        },
      };
    }

    const media = registerImages();
    const taskField = returnedWhole
      ? { taskRead: "whole" as const }
      : extraction?.kind === "fallback"
        ? { taskRead: "fallback" as const }
        : {};
    return {
      ok: true,
      ...diagnostic,
      value: {
        ...base,
        truncated,
        ...(compact
          ? compactView(
              result.content,
              room,
              joinHints(
                noticeHint,
                webPages && !webPages.direct ? INDEXED_LARGE_PAGE_HINT : LARGE_PAGE_HINT,
              ),
            )
          : { content, ...(noticeHint ? { hint: noticeHint } : {}) }),
        ...taskField,
        ...media,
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
