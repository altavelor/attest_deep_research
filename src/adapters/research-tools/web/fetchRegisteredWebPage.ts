import type { PageExtractor, WebPageFetchOptions } from "@application/ports";
import { ToolExecution } from "@core/agent";
import type { ImageMention } from "@core/media";
import {
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_HEAD_CHARS,
  PAGE_INLINE_CHARS,
  type PageExtract,
  type PageOutlineEntry,
} from "@core/web";
import type { ConcurrencyLimiter } from "@shared";
import type { PdfPageDeliveryDeps, PdfPageListing } from "../media/pdfPageListing";
import { extractForTask } from "./extractForTask";
import { pdfFetchOptions } from "./pdfFetchOptions";
import { pdfListingOfText } from "./pagePdfListing";
import { compactView } from "./pageViews";
import {
  loadRegisteredWebPage,
  webPageCancelledFailure,
  type RegisteredPageDeps,
} from "./loadRegisteredWebPage";
import {
  registerFetchedPageImages,
  withRegisteredPage,
  type PageImageRegistrar,
} from "./registeredPage";

export { webPageCancelledFailure };

export type TaskReadOutcome = "extracts" | "fallback" | "whole";

export interface FetchWebPageOutput extends PdfPageListing {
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
  images?: ImageMention[];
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
const EXTRACTS_HINT = "Verbatim passages that answer the task; read_page_range reads around one.";
const WHOLE_PAGE_HINT = "The page is short enough to be returned whole, so `task` was not needed.";
export const PROVIDER_PAGE_HINT =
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
  artifacts?: PageImageRegistrar;
  pdfPages?: PdfPageDeliveryDeps;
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
  return withRegisteredPage<FetchWebPageOutput>(
    deps,
    resultId,
    signal,
    async (registered, fetchSignal) => {
      const { webPages } = deps;
      const cap = maxContentChars ?? DEFAULT_FETCH_OPTIONS.maxContentChars;
      const result = await loadRegisteredWebPage(deps, registered, {
        ...DEFAULT_FETCH_OPTIONS,
        ...fetchTiming,
        maxContentChars: webPages?.maxPageChars ?? cap,
        maxResponseBytes: maxResponseBytes ?? responseBytesForBatch(1, webPages !== undefined),
        ...pdfFetchOptions(deps.pdfFetch),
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

      const pdfPage = {
        url: registered.canonicalUrl,
        title: registered.source.title,
        pdf: result.pdf,
      };
      const listPdf = (start: number, end: number) =>
        pdfListingOfText(deps, pdfPage, result.content, { start, end }, fetchSignal);
      if (extracts) {
        const passages = deps.evidence.addWebPassages(resultId, extracts, callId).slice();
        return {
          ok: true,
          ...diagnostic,
          value: {
            ...base,
            truncated,
            extracts: passages,
            hint: joinHints(EXTRACTS_HINT, providerHint),
            taskRead: "extracts",
            ...(extracts.length > 0
              ? await listPdf(
                  Math.min(...extracts.map(({ offset }) => offset)),
                  Math.max(...extracts.map(({ offset, text }) => offset + text.length)),
                )
              : {}),
          },
        };
      }

      const media = registerFetchedPageImages(deps.artifacts, result.pageImages);
      const listed = await listPdf(0, compact ? PAGE_HEAD_CHARS : content.length);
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
            ? compactView(result.content, room, joinHints(noticeHint, LARGE_PAGE_HINT))
            : { content, ...(noticeHint ? { hint: noticeHint } : {}) }),
          ...taskField,
          ...media,
          ...listed,
        },
      };
    },
  );
}
