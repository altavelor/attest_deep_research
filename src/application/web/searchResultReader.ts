import type {
  ChatWebPages,
  SearchProviderResult,
  WebPageFetchOptions,
  WebPageFetchResult,
} from "@application/ports";
import { validatePublicWebUrl, webEvidenceId } from "@application/sources";
import type { ChatWebPageInput } from "@core/chat/chatWebPage";
import {
  hostAllowed,
  isBotCheckPage,
  MAX_PROVIDER_PAGE_CHARS,
  MIN_PROVIDER_PAGE_CHARS,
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

type ResultPage = Pick<ChatWebPageInput, "evidenceId" | "url" | "title" | "snippet">;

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
    for (const { source, extractedText } of results) {
      if (queued.size >= MAX_JOBS_PER_RUN) break;
      const safe = validatePublicWebUrl(source.url);
      if (!safe.ok || !hostAllowed(safe.url, allowedHosts) || queued.has(safe.url)) continue;
      queued.add(safe.url);
      batch =
        batch?.background === background
          ? batch
          : { background, cancellation: linkAbortSignals(background, stop), pending: 0 };
      const current = batch;
      const { signal } = current.cancellation;
      const page = {
        evidenceId: webEvidenceId(safe.url),
        url: safe.url,
        title: source.title,
        snippet: source.snippet,
      };
      const providerText =
        typeof extractedText === "string" && extractedText.length >= MIN_PROVIDER_PAGE_CHARS
          ? extractedText.slice(0, Math.min(pages.maxPageChars, MAX_PROVIDER_PAGE_CHARS))
          : undefined;

      current.pending += 1;
      const download = new Promise<void>((finish) => {
        void limiter
          .run(async () => {
            const saved = await downloadIfNeeded(deps, page, providerText, allowedHosts, signal);
            const embedding =
              saved && !signal.aborted ? pages.embed(page.evidenceId, signal) : undefined;
            finish();
            await embedding;
          }, signal)
          .catch(() => finish())
          .finally(() => {
            current.pending -= 1;
            if (current.pending === 0) {
              current.cancellation.dispose();
              if (batch === current) batch = undefined;
            }
          });
      });
      pages.expect(download);
    }
  };
}

async function downloadIfNeeded(
  deps: ReaderDeps,
  page: ResultPage,
  providerText: string | undefined,
  hosts: readonly string[],
  signal: AbortSignal,
): Promise<boolean | undefined> {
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
    if (!ownsDownload()) return false;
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
    if (!ownsDownload()) return false;
    const entry = downloadedPage(result, hosts, pages.maxPageChars, providerText);
    if (typeof entry === "string") {
      await pages.recordFailure({ ...page, error: entry });
      return false;
    }
    const saved = await pages.save({
      ...page,
      ...entry,
      finalUrl: entry.finalUrl ?? page.url,
      version: pageFingerprint(entry.text),
      status: "found",
    });
    return saved !== undefined && ownsDownload();
  });
  const tracked = download.then(
    () => {},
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
    if (!isBotCheckPage(result.content)) {
      const text = result.content.slice(0, maxChars);
      return {
        finalUrl: finalUrl.url,
        text,
        contentType: result.contentType,
        truncated: result.truncated || text.length < result.content.length,
        images: result.pageImages,
      };
    }
    error = "The site answered with a bot check instead of the page.";
  } else {
    error = result.error.message;
    if (pageFetchSafety(result)) return error;
  }
  return providerText
    ? { text: providerText, contentType: "text/plain", truncated: true, origin: "search-provider" }
    : error;
}
