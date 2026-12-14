import { linkChatWebPageRead } from "@adapters/chat-web";
import type { WebPageFetchOptions } from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { ToolExecution, toolFailure } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import {
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_HEAD_CHARS,
  PAGE_INLINE_CHARS,
  PAGE_OUTLINE_ENTRIES,
  fitTaskPassages,
  hostAllowed,
  pageOutline,
  prefixWithinLimit,
  type PageExtract,
  type PageOutlineEntry,
} from "@core/web";
import { searchTaskPage } from "./searchTaskPage";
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
const TASK_PASSAGES_HINT = "Use read_page_range to read around a passage that matched the task.";
const TASK_PASSAGES_EXHAUSTED_HINT =
  "Matching passages could not fit. Use find_in_pages or read_page_range to read this page.";
const TASK_EMPTY_HINT =
  "No passage matched the task. Try other words with find_in_pages or read the page with read_page_range.";
const TASK_UNAVAILABLE_HINT = "Task lookup was unavailable, so the page is returned as usual.";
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
  artifacts?: {
    register(candidates: readonly ImageCandidate[]): ReadonlyArray<{ handle: string }>;
  };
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
  task?: string,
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
  const evidenceGeneration = task ? deps.evidence.webPageGeneration(resultId) : undefined;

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
    const indexedTask = !returnedWhole && webPages && task ? task : undefined;
    const hits =
      indexedTask && webPages
        ? await searchTaskPage(
            webPages,
            registered.evidenceId,
            indexedTask,
            { url: registered.canonicalUrl, finalUrl, version, hosts: deps.pageHosts },
            fetchSignal,
          )
        : [];
    if (fetchSignal?.aborted) return webPageCancelledFailure();

    const taskHint = returnedWhole ? WHOLE_PAGE_HINT : task ? TASK_UNAVAILABLE_HINT : "";
    const noticeHint = joinHints(taskHint, providerHint);
    const compact = Boolean(indexedTask) || isCompact(noticeHint);
    const rankStoredText = webPages !== undefined && maxContentChars !== undefined;
    const content = rankStoredText
      ? result.content
      : result.content.slice(0, compact ? PAGE_EVIDENCE_HEAD_CHARS : cap);
    const truncated = result.truncated || (!compact && content.length < totalChars);
    const upgraded = deps.evidence.upgradeWebPage(
      resultId,
      {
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
      },
      evidenceGeneration,
    );
    if (!upgraded) {
      return toolFailure(
        "web-fetch-page-changed",
        "The page changed while matching the task. Fetch the page again.",
        true,
      );
    }
    deps.onEvidenceVersion?.(version);

    const base = {
      resultId,
      evidenceId: registered.evidenceId,
      url: registered.canonicalUrl,
      finalUrl,
      totalChars,
      ...providerOrigin,
      contentType: result.contentType,
      truncated,
      untrustedEvidence: true as const,
    };
    const diagnostic = providerOrigin ? { diagnostic: providerOrigin } : {};
    const compactRoom =
      outputBudget === undefined
        ? Number.POSITIVE_INFINITY
        : outputBudget - JSON.stringify({ ok: true, ...base, taskRead: "fallback" }).length;
    const [firstHit] = hits;
    if (firstHit) {
      const hint = joinHints(TASK_PASSAGES_HINT, providerHint);
      const firstChar = String.fromCodePoint(firstHit.text.codePointAt(0) ?? 32);
      const firstRoom = JSON.stringify({
        extracts: [{ offset: firstHit.offset, text: firstChar }],
      }).length;
      const view = compactTaskView(result.content, compactRoom - firstRoom, hint);
      const extractsRoom = compactRoom - JSON.stringify({ ...view, extracts: [] }).length + 2;
      const passages = fitTaskPassages(result.content, hits, extractsRoom);
      if (passages.length > 0) {
        const extracts = deps.evidence
          .addWebPassages(resultId, passages, callId)
          .slice()
          .sort((a, b) => a.offset - b.offset);
        if (extracts.length > 0) {
          return {
            ok: true,
            ...diagnostic,
            value: { ...base, ...view, extracts, taskRead: "extracts" },
          };
        }
      }
    }

    const imageIds =
      deps.artifacts && Array.isArray(result.pageImages)
        ? deps.artifacts.register(result.pageImages).map((entry) => entry.handle)
        : [];
    const media = imageIds.length > 0 ? { imageIds } : {};
    const taskField = task
      ? { taskRead: returnedWhole ? ("whole" as const) : ("fallback" as const) }
      : {};
    return {
      ok: true,
      ...diagnostic,
      value: {
        ...base,
        ...(indexedTask
          ? compactTaskView(
              result.content,
              compactRoom - JSON.stringify(media).length,
              joinHints(firstHit ? TASK_PASSAGES_EXHAUSTED_HINT : TASK_EMPTY_HINT, providerHint),
            )
          : compact
            ? compactView(result.content, room, joinHints(noticeHint, LARGE_PAGE_HINT))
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

/** Builds the task view using its serialized size, so escaped text leaves room for passages. */
function compactTaskView(
  text: string,
  room: number,
  hint: string,
): Required<Pick<FetchWebPageOutput, "head" | "outline" | "hint">> {
  const outline = pageOutline(text, PAGE_OUTLINE_ENTRIES);
  const head = prefixWithinLimit(
    text,
    Math.min(PAGE_HEAD_CHARS, Math.max(0, Math.floor(room / 3))),
    (prefix) => JSON.stringify({ head: prefix, outline: [], hint }).length <= room,
  );
  while (outline.length > 0 && JSON.stringify({ head, outline, hint }).length > room) {
    outline.pop();
  }
  return { head, outline, hint };
}
