import { isVisibleStoredPage } from "@adapters/chat-web";
import type { ChatWebPages } from "@application/ports";
import { isWebResultCapacityError, type EvidenceRegistry } from "@application/sources";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { PAGE_EVIDENCE_HEAD_CHARS, PAGE_INLINE_CHARS } from "@core/web";

export interface PageSearchDeps {
  evidence: EvidenceRegistry;
  webPages: ChatWebPages;
  hosts?: readonly string[];
}

export interface RecordedPage {
  resultId: string;
  evidenceId: string;
  url: string;
  accepted: readonly { offset: number; text: string }[];
}

export type StoredText = ChatWebPageRecord & { text: string };

/**
 * Registers the passages returned to the model as evidence of their page, registering the page
 * first when this run never saw it, and returns the handle the model cites and reads by.
 */
export function recordPassages(
  deps: PageSearchDeps,
  page: StoredText,
  passages: readonly { offset: number; text: string }[],
  callId: string,
  query: string,
): RecordedPage | undefined {
  if (!deps.evidence.canReadStoredPage(page, { allowRefresh: true })) return;
  const registered = deps.evidence.registerWebResult(
    { url: page.url, title: page.title, snippet: page.snippet, rank: 1 },
    { callId, query, fetch: true },
  );
  if (!deps.evidence.canReadStoredPage(page)) {
    deps.evidence.upgradeWebPage(registered.resultId, {
      content: deps.webPages.direct
        ? page.text.slice(
            0,
            page.text.length <= PAGE_INLINE_CHARS ? page.text.length : PAGE_EVIDENCE_HEAD_CHARS,
          )
        : "",
      finalUrl: page.finalUrl,
      truncated: page.truncated,
      callId,
      version: page.version,
      storedAt: page.fetchedAt,
      ...(page.origin ? { origin: page.origin } : {}),
    });
  }
  return {
    resultId: registered.resultId,
    evidenceId: registered.evidenceId,
    url: registered.canonicalUrl,
    accepted: deps.evidence.addWebPassages(registered.resultId, passages, callId),
  };
}

/** Reads adjacent metadata and text under the same visibility rules as the page list. */
export async function storedTextOf(
  deps: PageSearchDeps,
  evidenceId: string,
): Promise<StoredText | undefined> {
  const [page, text] = await Promise.all([
    deps.webPages.get(evidenceId),
    deps.webPages.text(evidenceId),
  ]);
  return page &&
    text !== undefined &&
    isVisibleStoredPage(page, deps.hosts ?? []) &&
    deps.evidence.canReadStoredPage(page, { allowRefresh: true })
    ? { ...page, text }
    : undefined;
}

export type PassageRefusal = "page-not-in-session" | "page-evidence-full" | "web-result-capacity";

export interface PagePassage {
  evidenceId: string;
  offset: number;
  text: string;
  required?: number;
}

export type CitedPassage =
  { resultId: string; evidenceId: string; url: string; text: string } | { refused: PassageRefusal };

/**
 * Makes passages of stored pages citable before they are returned, one page at a time, and marks
 * those pages read. A passage the run has no room for is refused rather than returned uncited.
 */
export async function citePagePassages(
  deps: PageSearchDeps,
  passages: readonly PagePassage[],
  call: { callId: string; query: string; signal?: AbortSignal },
): Promise<CitedPassage[]> {
  const cited = new Array<CitedPassage>(passages.length);
  for (const evidenceId of new Set(passages.map((passage) => passage.evidenceId))) {
    const own = passages.flatMap((passage, index) =>
      passage.evidenceId === evidenceId ? [{ passage, index }] : [],
    );
    const page = await storedTextOf(deps, evidenceId);
    let recorded: RecordedPage | undefined;
    let refused: PassageRefusal = "page-not-in-session";
    try {
      recorded =
        page &&
        recordPassages(
          deps,
          page,
          own.map(({ passage: { offset, text } }) => ({ offset, text })),
          call.callId,
          call.query,
        );
    } catch (error) {
      if (!isWebResultCapacityError(error)) throw error;
      refused = "web-result-capacity";
    }
    for (const { passage, index } of own) {
      const accepted = recorded?.accepted.find(
        (entry) => entry.offset === passage.offset && entry.text.length >= (passage.required ?? 1),
      );
      cited[index] =
        recorded && accepted
          ? {
              resultId: recorded.resultId,
              evidenceId: recorded.evidenceId,
              url: recorded.url,
              text: accepted.text.slice(0, passage.text.length),
            }
          : { refused: recorded ? "page-evidence-full" : refused };
    }
    if (own.some(({ index }) => !("refused" in cited[index]!))) {
      await deps.webPages.markRead(evidenceId, call.signal).catch(() => {});
    }
  }
  return cited;
}
