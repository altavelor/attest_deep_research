import type {
  ChatWebDownload,
  ChatWebJobPage,
  ChatWebPages,
  SearchProvider,
  WebPageReader,
  WebPageFetchFailure,
  WebPageFetchOptions,
  WebPageFetchSuccess,
} from "@application/ports";
import {
  validatePublicWebUrl,
  type EvidenceRegistry,
  type WebHandleEntry,
} from "@application/sources";
import { pageFetchAbortFailure, pageFetchSafety } from "@application/web";
import { safeWebFetchError } from "@core/agent";
import { hostAllowed, pageFingerprint, STORED_PAGE_TTL_MS, type PageLink } from "@core/web";
import { scheduleTimeout } from "@shared";
import type { PdfFetchPolicy } from "./pdfFetchOptions";

const PENDING_DOWNLOAD_TIMEOUT_MS = 15_000;

type ProviderOrigin = { origin: "search-provider"; directFetchError: string };

type LoadedPage = Pick<
  WebPageFetchSuccess,
  "ok" | "finalUrl" | "content" | "contentType" | "truncated" | "pageImages" | "pageLinks" | "pdf"
> & { version: string; storedAt?: string; providerOrigin?: ProviderOrigin };

export interface RegisteredPageDeps {
  provider: SearchProvider | WebPageReader;
  evidence: EvidenceRegistry;
  webPages?: ChatWebPages;
  pageHosts?: readonly string[];
  pdfFetch?: PdfFetchPolicy;
}

export type PageUse = "read" | "load";

type PageLoadFailure = WebPageFetchFailure & { stillPending?: true };

/** Reuses a fresh page or coordinates its download and persistence with the rest of the chat. */
export async function loadRegisteredWebPage(
  deps: RegisteredPageDeps,
  page: Readonly<WebHandleEntry>,
  options: WebPageFetchOptions,
  use: PageUse = "read",
  saveSignal = options.signal,
): Promise<LoadedPage | PageLoadFailure> {
  const { webPages } = deps;
  if (!webPages) return downloadPage(deps, page, options);

  const { evidenceId } = page;
  const waitUntil = use === "load" ? undefined : performance.now() + PENDING_DOWNLOAD_TIMEOUT_MS;
  let pending: ChatWebDownload | undefined;
  while (!options.signal?.aborted && (pending = webPages.pending(evidenceId))) {
    const leftMs = waitUntil === undefined ? undefined : waitUntil - performance.now();
    if (!(await waitForDownload(pending, leftMs, options.signal))) {
      return { ...pageFetchAbortFailure(options.signal?.aborted === true), stillPending: true };
    }
  }
  if (options.signal?.aborted) return webPageCancelledFailure();

  const scope: ChatWebJobPage = { url: page.canonicalUrl };
  const ownsDownload = (): boolean => webPages.pending(evidenceId) === job;
  const load = Promise.resolve().then(async () => {
    const { stored, fetchedAt } = await readStoredPage(webPages, page, deps, use, options.signal);
    if (options.signal?.aborted || !ownsDownload()) return webPageCancelledFailure();
    if (stored) return stored;
    const downloaded = await downloadPage(deps, page, options);
    if (!ownsDownload()) return webPageCancelledFailure();
    if (downloaded.ok && !saveSignal?.aborted) {
      scope.finalUrl = downloaded.finalUrl;
      const observed = Date.now();
      const saved = await savePage(webPages, page, downloaded, use, saveSignal);
      if (saved?.version === downloaded.version && saved.finalUrl === downloaded.finalUrl) {
        downloaded.storedAt = saved.fetchedAt;
      } else {
        downloaded.storedAt = new Date(
          Math.max(observed, Date.parse(fetchedAt ?? "") || 0),
        ).toISOString();
      }
    }
    return ownsDownload() ? downloaded : webPageCancelledFailure();
  });
  const job: Promise<void> = load.then(
    () => {},
    () => {},
  );
  webPages.track(evidenceId, job);
  webPages.expect(job, scope);
  return load;
}

type LoadedPageLinks = { ok: true; links: readonly PageLink[]; downloaded: boolean };

/**
 * Returns the links of a page from its stored copy, or from a download that is not saved: listing
 * links must not replace text the run has read or bring back a page removed from the chat.
 */
export async function loadRegisteredPageLinks(
  deps: RegisteredPageDeps,
  page: Readonly<WebHandleEntry>,
  options: WebPageFetchOptions,
): Promise<LoadedPageLinks | WebPageFetchFailure> {
  const stored = await deps.webPages?.get(page.evidenceId).catch(() => undefined);
  const hosts = deps.pageHosts ?? [];
  if (
    stored?.links &&
    stored.state !== "failed" &&
    stored.url === page.canonicalUrl &&
    hostAllowed(stored.finalUrl, hosts)
  ) {
    return { ok: true, links: stored.links, downloaded: false };
  }
  const result = await downloadPage(deps, page, options);
  if (!result.ok) return result;
  return { ok: true, links: result.pageLinks ?? [], downloaded: !result.providerOrigin };
}

async function readStoredPage(
  webPages: ChatWebPages,
  page: Readonly<WebHandleEntry>,
  deps: RegisteredPageDeps,
  use: PageUse,
  signal?: AbortSignal,
): Promise<{ stored?: LoadedPage; fetchedAt?: string }> {
  const { evidenceId, canonicalUrl } = page;
  const hosts = deps.pageHosts ?? [];
  try {
    const [stored, content] = await Promise.all([
      webPages.get(evidenceId),
      webPages.text(evidenceId),
    ]);
    const observed = { fetchedAt: stored?.fetchedAt };
    if (
      signal?.aborted ||
      !stored ||
      content === undefined ||
      !deps.evidence.canReadStoredPage({ ...stored, text: content }, { allowRefresh: true }) ||
      stored.url !== canonicalUrl ||
      stored.origin ||
      stored.state === "failed"
    )
      return observed;
    const age = Date.now() - Date.parse(stored.fetchedAt);
    if (!(age >= 0 && age < STORED_PAGE_TTL_MS)) return observed;
    const finalUrl = validatePublicWebUrl(stored.finalUrl);
    if (!finalUrl.ok || !hostAllowed(stored.url, hosts) || !hostAllowed(finalUrl.url, hosts))
      return observed;
    const touched =
      use === "load"
        ? webPages.markUsed(evidenceId, signal)
        : webPages.markRead(evidenceId, signal);
    await touched.catch(() => {});
    return {
      ...observed,
      stored: {
        ok: true,
        finalUrl: finalUrl.url,
        content,
        contentType: stored.contentType,
        truncated: stored.truncated,
        version: stored.version,
        storedAt: stored.fetchedAt,
        pageImages: stored.images,
        pageLinks: stored.links,
        ...(stored.pdf ? { pdf: stored.pdf } : {}),
      },
    };
  } catch {
    return {};
  }
}

async function downloadPage(
  deps: RegisteredPageDeps,
  registered: Readonly<WebHandleEntry>,
  options: WebPageFetchOptions,
): Promise<LoadedPage | WebPageFetchFailure> {
  const { provider } = deps;
  if (!provider.fetchPage) {
    return pageFailure("web-fetch-unsupported", "The web provider cannot fetch pages.");
  }
  const { signal } = options;
  let result: Awaited<ReturnType<NonNullable<SearchProvider["fetchPage"]>>>;
  try {
    result = await provider.fetchPage(registered.canonicalUrl, options);
  } catch (error) {
    if (signal?.aborted || (error as { name?: unknown } | null)?.name === "AbortError") {
      return webPageCancelledFailure();
    }
    result = pageFailure("web-fetch-failed", "Page fetch failed.", true);
  }
  if (signal?.aborted) return webPageCancelledFailure();
  if (
    !result ||
    typeof result !== "object" ||
    typeof result.ok !== "boolean" ||
    (!result.ok && typeof result.error?.code !== "string")
  ) {
    return pageFailure("web-fetch-invalid-response", "Page fetch returned an invalid response.");
  }
  if (!result.ok && typeof result.error.message !== "string") {
    result = { ...result, error: { ...result.error, message: "Page fetch failed." } };
  }
  if (!result.ok) {
    if (pageFetchSafety(result)) return result;
    const stored = await deps.webPages?.get(registered.evidenceId).catch(() => undefined);
    const current = deps.evidence.resolveWebResult(registered.resultId);
    if (
      !current?.providerText ||
      current.pageOrigin === "direct" ||
      (stored && stored.state !== "failed" && !stored.origin)
    )
      return result;
    const content = current.providerText.slice(0, options.maxContentChars);
    return {
      ok: true,
      finalUrl: registered.canonicalUrl,
      content,
      contentType: "text/plain",
      truncated: true,
      version: pageFingerprint(content),
      providerOrigin: {
        origin: "search-provider",
        directFetchError: safeWebFetchError(result.error.code),
      },
    };
  }

  const finalUrl = validatePublicWebUrl(result.finalUrl);
  if (
    !finalUrl.ok ||
    typeof result.content !== "string" ||
    typeof result.contentType !== "string" ||
    typeof result.truncated !== "boolean"
  )
    return pageFailure("web-fetch-invalid-response", "Page fetch returned unsafe metadata.");
  if (!hostAllowed(finalUrl.url, deps.pageHosts ?? [])) return restrictedPageFailure();

  const content = result.content.slice(0, options.maxContentChars);
  return {
    ...result,
    finalUrl: finalUrl.url,
    content,
    truncated: result.truncated || content.length < result.content.length,
    version: pageFingerprint(content),
  };
}

async function savePage(
  webPages: ChatWebPages,
  registered: Readonly<WebHandleEntry>,
  page: LoadedPage,
  use: PageUse,
  signal?: AbortSignal,
) {
  const { evidenceId, canonicalUrl, source } = registered;
  try {
    const saved = await webPages.save(
      {
        evidenceId,
        url: canonicalUrl,
        finalUrl: page.finalUrl,
        title: source.title,
        snippet: source.snippet,
        contentType: page.contentType,
        text: page.content,
        truncated: page.truncated,
        version: page.version,
        images: Array.isArray(page.pageImages) ? page.pageImages : undefined,
        links: page.pageLinks?.length ? page.pageLinks : undefined,
        ...(page.pdf ? { pdf: page.pdf } : {}),
        ...(page.providerOrigin ? { origin: page.providerOrigin.origin } : {}),
        status: use === "load" ? "found" : "read",
      },
      signal,
      { deliberate: true },
    );
    if (saved) {
      const { url, finalUrl } = saved;
      void webPages.embed(evidenceId, undefined, { url, finalUrl }).catch(() => {});
    }
    return saved;
  } catch {
    return;
  }
}

/** Tells whether another reader's download of the page ended within the time left. */
function waitForDownload(
  pending: ChatWebDownload,
  timeoutMs: number | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted || (timeoutMs !== undefined && timeoutMs <= 0)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const finish = (finished: boolean) => {
      timer?.cancel();
      signal?.removeEventListener("abort", stop);
      resolve(finished);
    };
    const stop = () => finish(false);
    const timer = timeoutMs === undefined ? undefined : scheduleTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    void pending.then(
      () => finish(true),
      () => finish(true),
    );
  });
}

export function restrictedPageFailure() {
  return pageFailure(
    "web-fetch-resource-restricted",
    "Page is outside the sub-agent resource allow-list.",
  );
}

export function webPageCancelledFailure() {
  return pageFailure("web-fetch-cancelled", "Page fetch was cancelled.");
}

function pageFailure(code: string, message: string, retryable = false): WebPageFetchFailure {
  return { ok: false, error: { code, message, retryable } };
}
