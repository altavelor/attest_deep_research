import { isVisibleStoredPage } from "@adapters/chat-web";
import type { ChatWebPages } from "@application/ports";
import { isWebResultCapacityError, type EvidenceRegistry } from "@application/sources";
import { storedMcpOrigin, type ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { AnswerArtifactRegistry } from "../media/AnswerArtifactRegistry";
import type { PdfPageDeliveryDeps } from "../media/pdfPageListing";
import {
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_INLINE_CHARS,
  type PageExtract,
  type PageExtractCandidate,
} from "@core/web";

export interface PageSearchDeps {
  evidence: EvidenceRegistry;
  webPages: ChatWebPages;
  hosts?: readonly string[];
  pagesFrom?: "mcp";
  artifacts?: AnswerArtifactRegistry;
  pdfPages?: PdfPageDeliveryDeps;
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
  passages: readonly PageExtractCandidate[],
  callId: string,
  query: string,
): RecordedPage | undefined {
  if (!deps.evidence.canReadStoredPage(page, { allowRefresh: true })) return;
  const registered = page.mcp
    ? deps.evidence.registerMcpPage(
        {
          url: page.url,
          title: page.title,
          snippet: page.snippet,
          origin: storedMcpOrigin(page.mcp),
        },
        { callId },
      )
    : deps.evidence.registerWebResult(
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

export type PassageRefusal =
  "page-not-in-session" | "page-changed" | "page-evidence-full" | "web-result-capacity";

export interface PagePassage extends PageExtract {
  evidenceId: string;
  preferred?: PageExtract;
  required?: number;
}

export type CitedPassage =
  | {
      resultId: string;
      evidenceId: string;
      url: string;
      offset: number;
      text: string;
      preferred: boolean;
    }
  | { refused: PassageRefusal };

/** Picks what the evidence took of a passage: all of it as needed, or else its preferred part. */
function takenPart(
  { offset, text, preferred, required }: PagePassage,
  accepted: readonly PageExtract[],
): (PageExtract & { preferred: boolean }) | undefined {
  const holding = (at: number, length: number) =>
    accepted.find((entry) => entry.offset === at && entry.text.length >= length);
  const whole = holding(offset, required ?? (preferred ? text.length : 1));
  if (whole) return { offset, text: whole.text.slice(0, text.length), preferred: false };
  return preferred && holding(preferred.offset, preferred.text.length)
    ? { ...preferred, preferred: true }
    : undefined;
}

/**
 * Makes passages of stored pages citable before they are returned, one page at a time, and marks
 * those pages read. A passage the page no longer holds, or the run has no room for, is refused
 * rather than returned uncited.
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
    const current = own.filter(({ passage }) =>
      page?.text.startsWith(passage.text, passage.offset),
    );
    let recorded: RecordedPage | undefined;
    let refused: PassageRefusal = "page-not-in-session";
    try {
      recorded =
        page && current.length > 0
          ? recordPassages(
              deps,
              page,
              current.map(({ passage: { offset, text, preferred } }) => ({
                offset,
                text,
                ...(preferred ? { preferred, uncut: true as const } : {}),
              })),
              call.callId,
              call.query,
            )
          : undefined;
    } catch (error) {
      if (!isWebResultCapacityError(error)) throw error;
      refused = "web-result-capacity";
    }
    for (const entry of own) {
      const stale = page !== undefined && !current.includes(entry);
      const taken = recorded && !stale && takenPart(entry.passage, recorded.accepted);
      cited[entry.index] = taken
        ? {
            resultId: recorded!.resultId,
            evidenceId: recorded!.evidenceId,
            url: recorded!.url,
            ...taken,
          }
        : { refused: stale ? "page-changed" : recorded ? "page-evidence-full" : refused };
    }
    if (own.some(({ index }) => !("refused" in cited[index]))) {
      await deps.webPages.markRead(evidenceId, call.signal).catch(() => {});
    }
  }
  return cited;
}
