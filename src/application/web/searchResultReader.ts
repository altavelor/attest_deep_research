import type {
  ChatWebDownload,
  ChatWebJobPage,
  ChatWebPages,
  SearchProviderResult,
  WebPageFetchOptions,
  WebPageFetchResult,
} from "@application/ports";
import { validatePublicWebUrl, webEvidenceId } from "@application/sources";
import type { ChatWebPageInput, ChatWebPageRecord } from "@core/chat/chatWebPage";
import {
  hostAllowed,
  isBotCheckPage,
  MAX_PROVIDER_PAGE_CHARS,
  MIN_PROVIDER_PAGE_CHARS,
  MIN_STORED_PAGE_TEXT_CHARS,
  pageFingerprint,
  STORED_PAGE_TTL_MS,
} from "@core/web";
import { linkAbortSignals, type ConcurrencyLimiter } from "@shared";
import { pageFetchRejection, pageFetchSafety } from "./pageFetchErrors";

const MAX_JOBS_PER_RUN = 200;
const BACKGROUND_FETCH_OPTIONS = { timeoutMs: 15_000, maxResponseBytes: 2_097_152 };

interface ReaderDeps {
  pages: ChatWebPages;
  fetch(url: string, options: WebPageFetchOptions): Promise<WebPageFetchResult>;
  limiter: ConcurrencyLimiter;
  now(): number;
  stop: AbortSignal;
}

type ResultPage = Pick<ChatWebPageInput, "evidenceId" | "title" | "snippet"> & ChatWebJobPage;

interface ReadBatch {
  background: AbortSignal;
  cancellation: ReturnType<typeof linkAbortSignals>;
  pending: number;
}

/** Queues direct downloads of the safe search results seen in one run. */
export function createSearchResultReader(
  deps: ReaderDeps,
): (results: readonly SearchProviderResult[], allowedHosts?: readonly string[]) => void {
  const { pages, limiter, stop } = deps;
  const queued = new Set<string>();
  let batch: ReadBatch | undefined;

  return (results, allowedHosts = []) => {
    const background = pages.background;
    if (stop.aborted || background.aborted) return;
    for (const result of results) {
      if (queued.size >= MAX_JOBS_PER_RUN) break;
      const source = result?.source;
      if (typeof source?.url !== "string") continue;
      const safe = validatePublicWebUrl(source.url);
      if (!safe.ok || !hostAllowed(safe.url, allowedHosts) || queued.has(safe.url)) continue;
      queued.add(safe.url);
      batch =
        batch?.background === background
          ? batch
          : { background, cancellation: linkAbortSignals(background, stop), pending: 0 };
      const current = batch;
      const { signal } = current.cancellation;
      const page: ResultPage = {
        evidenceId: webEvidenceId(safe.url),
        url: safe.url,
        title: typeof source.title === "string" ? source.title : "",
        snippet: typeof source.snippet === "string" ? source.snippet : "",
      };
      const { extractedText } = result;
      const providerText =
        typeof extractedText === "string" && extractedText.length >= MIN_PROVIDER_PAGE_CHARS
          ? extractedText.slice(0, Math.min(pages.maxPageChars, MAX_PROVIDER_PAGE_CHARS))
          : undefined;

      current.pending += 1;
      let embedding: Promise<void> | undefined;
      const download = limiter
        .run(async () => {
          const saved = await downloadIfNeeded(deps, page, providerText, allowedHosts, signal);
          if (saved && !signal.aborted) {
            const { url, finalUrl } = saved;
            embedding = pages.embed(page.evidenceId, signal, { url, finalUrl, background: true });
          }
        }, signal)
        .catch(() => {});
      pages.expect(download, page);
      void download
        .then(() => embedding)
        .catch(() => {})
        .finally(() => {
          current.pending -= 1;
          if (current.pending === 0) {
            current.cancellation.dispose();
            if (batch === current) batch = undefined;
          }
        });
    }
  };
}

async function downloadIfNeeded(
  deps: ReaderDeps,
  page: ResultPage,
  providerText: string | undefined,
  hosts: readonly string[],
  signal: AbortSignal,
): Promise<ChatWebPageRecord | undefined> {
  const { pages } = deps;
  const { evidenceId } = page;
  if (pages.pending(evidenceId)) return;

  const stored = await pages.get(evidenceId).catch(() => undefined);
  if (signal.aborted || pages.pending(evidenceId)) return;
  if (stored) {
    const age = deps.now() - Date.parse(stored.fetchedAt);
    if (age >= 0 && age < STORED_PAGE_TTL_MS) return;
  }

  const ownsDownload = (): boolean => !signal.aborted && pages.pending(evidenceId) === tracked;
  const download = Promise.resolve().then(async () => {
    if (!ownsDownload()) return;
    let result: WebPageFetchResult;
    try {
      result = await deps.fetch(page.url, {
        ...BACKGROUND_FETCH_OPTIONS,
        maxContentChars: pages.maxPageChars,
        signal,
      });
    } catch (error) {
      result = pageFetchRejection(error);
    }
    if (!ownsDownload()) return;
    const entry = downloadedPage(result, hosts, pages.maxPageChars, providerText);
    if (typeof entry === "string") {
      await pages.recordFailure({ ...page, error: entry }, signal);
      return;
    }
    page.finalUrl = entry.finalUrl ?? page.url;
    const version = pageFingerprint(entry.text);
    const saved = await pages.save(
      {
        ...page,
        ...entry,
        finalUrl: page.finalUrl,
        version,
        status: "found",
      },
      signal,
    );
    return ownsDownload() &&
      saved?.version === version &&
      saved.finalUrl === page.finalUrl &&
      saved.origin === entry.origin
      ? saved
      : undefined;
  });
  const tracked: ChatWebDownload = download.then(
    (saved) => {
      if (!saved || saved.origin) return undefined;
      const { version, fetchedAt, finalUrl } = saved;
      return { version, fetchedAt, finalUrl };
    },
    () => {},
  );
  pages.track(evidenceId, tracked);
  return download;
}

type DownloadedPage = Pick<
  ChatWebPageInput,
  "text" | "contentType" | "truncated" | "images" | "origin"
> & { finalUrl?: string };

function downloadedPage(
  result: WebPageFetchResult,
  hosts: readonly string[],
  maxChars: number,
  providerText?: string,
): DownloadedPage | string {
  let error: string;
  if (result.ok) {
    const finalUrl = validatePublicWebUrl(result.finalUrl);
    if (!finalUrl.ok) return "The fetched page URL is not allowed.";
    if (!hostAllowed(finalUrl.url, hosts))
      return "Page is outside the sub-agent resource allow-list.";
    if (isBotCheckPage(result.content)) {
      error = "The site answered with a bot check instead of the page.";
    } else if (result.content.trim().length < MIN_STORED_PAGE_TEXT_CHARS) {
      error = "The page has too little text to be indexed.";
    } else {
      const text = result.content.slice(0, maxChars);
      return {
        finalUrl: finalUrl.url,
        text,
        contentType: result.contentType,
        truncated: result.truncated || text.length < result.content.length,
        images: result.pageImages,
      };
    }
  } else {
    error = result.error.message;
    if (pageFetchSafety(result)) return error;
  }
  return providerText
    ? { text: providerText, contentType: "text/plain", truncated: true, origin: "search-provider" }
    : error;
}
