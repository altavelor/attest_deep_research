import { isVisibleStoredPage } from "@adapters/chat-web";
import type { ChatWebPages } from "@application/ports";
import type { EvidenceRegistry } from "@application/sources";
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
