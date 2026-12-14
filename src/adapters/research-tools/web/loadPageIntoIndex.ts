import { chatWebPageFragments, type ChatWebChunking } from "@adapters/chat-web";
import type { ChatWebPages, WebPageFetchOptions } from "@application/ports";
import type { WebHandleEntry } from "@application/sources";
import { pageFetchAbortFailure, pageFetchSafety } from "@application/web";
import { ToolExecution, toolFailure } from "@core/agent";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { pagePositions } from "@core/web";
import { linkAbortSignals, redactSensitiveText } from "@shared";
import {
  loadRegisteredWebPage,
  webPageCancelledFailure,
  type RegisteredPageDeps,
} from "./loadRegisteredWebPage";
import { registerPageImages, withRegisteredPage, type PageImageRegistrar } from "./registeredPage";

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
  text: string;
}

/**
 * Downloads and stores a search result unless the chat holds a fresh copy, and waits for its
 * embedding while the call's window is open. A page downloaded in time is stored and embedded even
 * when the window closes first; only the run or the removal of the page stops that.
 */
export async function loadPageIntoIndex(
  deps: PageLoadDeps,
  resultId: string,
  window: PageLoadWindow,
): Promise<ToolExecution<PageInIndex>> {
  return withRegisteredPage<PageInIndex>(
    deps,
    resultId,
    window.run,
    async (registered, kept = window.run) => {
      const waiting = linkAbortSignals(window.signal, kept);
      try {
        return await storeAndAwait(deps, registered, window, kept, waiting.signal);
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
  if (record) {
    settled = await Promise.race([
      deps.webPages.embed(evidenceId, window.run, { url: canonicalUrl, finalUrl }).then(() => true),
      aborted(waiting).then(() => false),
    ]);
    if (kept.aborted) return webPageCancelledFailure();
    record = await stored();
  }
  const text = record && (await deps.webPages.text(evidenceId));
  if (!record || text === undefined) {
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
  return {
    ok: true,
    value: {
      text,
      entry: {
        url: canonicalUrl.slice(0, MAX_ECHOED_URL_CHARS),
        finalUrl: finalUrl.slice(0, MAX_ECHOED_URL_CHARS),
        title: record.title.slice(0, MAX_TITLE_CHARS),
        status: record.state === "indexed" ? "ready" : settled ? "words-only" : "processing",
        totalChars: record.chars,
        fragments: chatWebPageFragments(record, text, deps.chunking?.() ?? null).length,
        ...(pdfPages !== undefined ? { pdfPages } : {}),
        truncated: record.truncated,
        ...providerOrigin,
        ...registerPageImages(deps.artifacts, result.pageImages),
      },
    },
  };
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
