import type { ResearchEvidenceSnapshot } from "@application/sources/evidence";
import type { RetrievedChunk } from "@core/model";
import { sourceLabel } from "@core/retrieval";
import { MAX_PAGE_EVIDENCE_CHARS, PAGE_SET_LIMITS } from "@core/web";

export const FORCED_ANSWER_EVIDENCE_CHARS = 60_000;

const SEARCH_HIT_BUDGET_CHARS = 10_000;
const SEARCH_HIT_EXCERPT_CHARS = 500;
const SYNTHESIS_EXCERPT_CHARS = 1_500;

/**
 * Formats the evidence of a run as cited excerpts within `evidenceChars`: opened documents share
 * what the fixed search-hit allowance leaves, and unread search hits keep that allowance.
 */
export function forcedAnswerExcerpts(
  snapshot: ResearchEvidenceSnapshot,
  evidenceChars = FORCED_ANSWER_EVIDENCE_CHARS,
): string[] {
  const opened: RetrievedChunk[] = [];
  const unread: RetrievedChunk[] = [];
  for (const chunk of snapshot.evidence) {
    if (chunk.source.kind === "web" && !chunk.source.wasContentFetched) unread.push(chunk);
    else opened.push(chunk);
  }

  const excerpts: string[] = [];
  let remainingOpenedChars = Math.max(0, evidenceChars - SEARCH_HIT_BUDGET_CHARS);
  for (const [index, chunk] of opened.entries()) {
    const share = Math.floor(remainingOpenedChars / (opened.length - index));
    const cap =
      chunk.source.kind === "web" ? PAGE_SET_LIMITS.full.evidenceChars : MAX_PAGE_EVIDENCE_CHARS;
    const length = Math.min(chunk.text.length, cap, share);
    if (length < SYNTHESIS_EXCERPT_CHARS && length < chunk.text.length) continue;
    excerpts.push(formatExcerpt(chunk, length));
    remainingOpenedChars -= length;
  }

  let remainingHitChars = SEARCH_HIT_BUDGET_CHARS;
  for (const chunk of unread) {
    const length = Math.min(chunk.text.length, SEARCH_HIT_EXCERPT_CHARS);
    if (length > remainingHitChars) continue;
    excerpts.push(formatExcerpt(chunk, length));
    remainingHitChars -= length;
  }
  return excerpts;
}

function formatExcerpt(chunk: RetrievedChunk, length: number): string {
  const { id, source, text } = chunk;
  const label =
    source.kind === "web" ? `${source.title || source.url} — ${source.url}` : sourceLabel(source);
  const header = `[${id}] ${label}`.replace(/[\r\n]+/g, " ");
  return `${header}\n${text.slice(0, length)}`;
}
