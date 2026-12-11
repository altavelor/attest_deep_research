import { unescapePromptText } from "./promptText";
import { closeOpenFence } from "./reportFences";
import { MAX_REPORT_DRAFT_CHARS } from "./reportReview";
import { replaceReportSections, splitReportSections } from "./reportSections";

const SECTION_ELEMENT = /<section\s+number="(\d+)"\s*>([\s\S]*?)<\/section>/gu;

/**
 * Reads the revision reply into the draft with the rewritten sections in place, taking only the
 * asked numbers. Returns null for a cut reply, one with no readable section element, a rewrite that
 * loses or adds a section heading or leaves a code fence open, and a draft over its stored bound.
 */
export function readReportRevision(
  reply: { raw: string; cut: boolean },
  sections: readonly string[],
  asked: ReadonlySet<number>,
): string | null {
  if (reply.cut) return null;
  const rewritten = new Map<number, string>();
  for (const [, digits, body] of reply.raw.matchAll(SECTION_ELEMENT)) {
    const number = Number(digits);
    const original = sections[number - 1];
    const text = unescapePromptText(body!).trim();
    if (original === undefined || !asked.has(number) || text === "" || rewritten.has(number)) {
      continue;
    }
    if (!isOneSectionLike(text, original)) return null;
    rewritten.set(number, text);
  }
  if (rewritten.size === 0) return null;
  const revised = replaceReportSections(sections, rewritten);
  return revised.length > MAX_REPORT_DRAFT_CHARS ? null : revised;
}

/** Tells whether a text can stand where a section stood without changing the headings around it. */
function isOneSectionLike(text: string, original: string): boolean {
  return (
    closeOpenFence(text) === text &&
    splitReportSections(text).length === 1 &&
    startsWithHeading(text) === startsWithHeading(original)
  );
}

function startsWithHeading(text: string): boolean {
  return text.trimStart().startsWith("## ");
}
