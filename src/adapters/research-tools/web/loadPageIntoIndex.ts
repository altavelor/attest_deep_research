import {
  chatWebPageFragments,
  linkChatWebPageRead,
  type ChatWebChunking,
} from "@adapters/chat-web";
import type { ChatWebPages, WebPageFetchOptions } from "@application/ports";
import type { WebHandleEntry } from "@application/sources";
import { pageFetchAbortFailure, pageFetchSafety } from "@application/web";
import { ToolExecution, toolFailure } from "@core/agent";
import type { ChatWebPageFragment, ChatWebPageRecord } from "@core/chat/chatWebPage";
import { pagePositions } from "@core/web";
import { linkAbortSignals, redactSensitiveText } from "@shared";
import {
  loadRegisteredWebPage,
  webPageCancelledFailure,
  type RegisteredPageDeps,
} from "./loadRegisteredWebPage";
import { registerPageImages, withRegisteredPage, type PageImageRegistrar } from "./registeredPage";
import type { PageVersionText, QuestionReading } from "./PageQuestionReader";

const MAX_TITLE_CHARS = 300;
const MAX_ERROR_CHARS = 200;
export const MAX_ECHOED_URL_CHARS = 2_048;

export interface PageLoadDeps extends RegisteredPageDeps {
  webPages: ChatWebPages;
  artifacts?: PageImageRegistrar;
  chunking?: () => ChatWebChunking | null;
}

export interface PageLoadWindow {
  download: WebPageFetchOptions;
  signal: AbortSignal;
  deadline: AbortSignal;
  run: AbortSignal;
}

export type LoadedPageStatus = "ready" | "processing" | "words-only";

export interface LoadedPageEntry {
  url: string;
  finalUrl: string;
  title: string;
  status: LoadedPageStatus;
  totalChars: number;
  fragments: number;
  pdfPages?: number;
  truncated: boolean;
  origin?: "search-provider";
  directFetchError?: string;
  imageIds?: string[];
}

export interface PageInIndex {
  entry: LoadedPageEntry;
  evidenceId: string;
  text: string;
  fragments: readonly ChatWebPageFragment[];
  reading: QuestionReading;
}

export type ReadStoredPage = (
  page: PageVersionText,
  signal: AbortSignal,
) => Promise<QuestionReading>;

/**
 * Downloads and stores a search result unless the chat holds a fresh copy, has its text read at once
 * and waits for its embedding and reading while the call's window is open. A page downloaded in time is
 * stored, read and embedded even when the window closes first, and one whose reading outlasts the
 * window comes back unread while that reading goes on until the run or the page's removal stops it.
 */
export async function loadPageIntoIndex(
  deps: PageLoadDeps,
  resultId: string,
  window: PageLoadWindow,
  read: ReadStoredPage,
): Promise<ToolExecution<PageInIndex>> {
  return withRegisteredPage<PageInIndex>(
    deps,
    resultId,
    window.run,
    async (registered, kept = window.run) => {
      const waiting = linkAbortSignals(window.signal, kept);
      try {
        return await storeAndAwait(deps, registered, window, kept, waiting.signal, read);
      } finally {
        waiting.dispose();
      }
    },
  );
}

/** Takes an opened page through its download and embedding; `kept` outlives the call's window. */
async function storeAndAwait(
  deps: PageLoadDeps,
  registered: Readonly<WebHandleEntry>,
  window: PageLoadWindow,
  kept: AbortSignal,
  waiting: AbortSignal,
  read: ReadStoredPage,
): Promise<ToolExecution<PageInIndex>> {
  const result = await loadRegisteredWebPage(
    deps,
    registered,
    { ...window.download, signal: waiting },
    "load",
    kept,
  );
  if (kept.aborted) return webPageCancelledFailure();
  if (!result.ok) {
    const failure = window.deadline.aborted ? pageFetchAbortFailure(false) : result;
    if (!result.stillPending && !pageFetchSafety(failure)) {
      await recordFailedLoad(deps.webPages, registered, failure.error.message, window.run);
    }
    return failure;
  }

  const { resultId, evidenceId, canonicalUrl } = registered;
  const { finalUrl, version, providerOrigin } = result;
  const stored = async (): Promise<ChatWebPageRecord | undefined> => {
    const record = await deps.webPages.get(evidenceId);
    return record?.version === version && record.state !== "failed" ? record : undefined;
  };
  let record = await stored();
  let settled = true;
  let reading: Promise<QuestionReading> | undefined;
  if (record) {
    const arrived = await deps.webPages.text(evidenceId);
    if (arrived !== undefined) {
      const link = linkChatWebPageRead(deps.webPages, evidenceId, window.run);
      reading = read({ evidenceId, version, text: arrived }, link.signal).finally(link.dispose);
    }
    settled = await Promise.race([
      deps.webPages.embed(evidenceId, window.run, { url: canonicalUrl, finalUrl }).then(() => true),
      aborted(waiting).then(() => false),
    ]);
    record = await stored();
  }
  const text = record && (await deps.webPages.text(evidenceId));
  const answered = await (reading && Promise.race([reading, aborted(waiting).then(unreadInTime)]));
  if (kept.aborted) return webPageCancelledFailure();
  if (!record || text === undefined || !answered) {
    return toolFailure(
      "web-page-not-stored",
      "The page was downloaded but this chat's web index could not keep it.",
    );
  }
  deps.evidence.commitWebPage?.(resultId);
  const pdfPages =
    record.contentType === "application/pdf"
      ? pagePositions(text, [text.length], { pdfPages: true })[0]?.pdfPage
      : undefined;
  const fragments = chatWebPageFragments(record, text, deps.chunking?.() ?? null);
  return {
    ok: true,
    value: {
      evidenceId,
      text,
      fragments,
      reading: answered,
      entry: {
        url: canonicalUrl.slice(0, MAX_ECHOED_URL_CHARS),
        finalUrl: finalUrl.slice(0, MAX_ECHOED_URL_CHARS),
        title: record.title.slice(0, MAX_TITLE_CHARS),
        status: record.state === "indexed" ? "ready" : settled ? "words-only" : "processing",
        totalChars: record.chars,
        fragments: fragments.length,
        ...(pdfPages !== undefined ? { pdfPages } : {}),
        truncated: record.truncated,
        ...providerOrigin,
        ...registerPageImages(deps.artifacts, result.pageImages),
      },
    },
  };
}

function unreadInTime(): QuestionReading {
  return { candidates: [], partsRead: 0, readChars: 0, failure: "timeout" };
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** Records why a page could not be loaded, so the chat can list it as failed. */
function recordFailedLoad(
  webPages: ChatWebPages,
  { evidenceId, canonicalUrl, source }: Readonly<WebHandleEntry>,
  reason: string,
  signal: AbortSignal,
): Promise<void> {
  return webPages.recordFailure(
    {
      evidenceId,
      url: canonicalUrl,
      title: source.title,
      snippet: source.snippet,
      error: redactSensitiveText(reason).slice(0, MAX_ERROR_CHARS),
    },
    signal,
  );
}
