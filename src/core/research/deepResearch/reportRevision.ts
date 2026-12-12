import type { ReviewFailure } from "@core/diagnosticsReview";
import { escapeReportHtml } from "./exportMarkdown";
import { unescapePromptText } from "./promptText";
import { closeOpenFence } from "./reportFences";
import { MAX_REPORT_DRAFT_CHARS } from "./reportReview";
import { replaceReportSections, splitReportSections } from "./reportSections";

const SECTION_ELEMENT =
  /<section\s+number="(\d+)"\s*>((?:(?!<section\s+number=)[\s\S])*?)<\/section>/gu;
const SECTION_OPENER = /<section\s+number=/gu;
const SECTION_CLOSER = /<\/section>/gu;

export type { ReviewFailure };

/**
 * Reads the revision reply into the draft with the asked sections rewritten, their HTML outside
 * code kept as text. Returns null for a cut reply, one with no readable section element or with a
 * section tag that bounds no element, a rewrite that moves a section heading or leaves a code fence
 * open, and a draft over its stored bound.
 */
export function readReportRevision(
  reply: { raw: string; cut: boolean },
  sections: readonly string[],
  asked: ReadonlySet<number>,
): string | null {
  const checked = checkReportRevision(reply, sections, asked);
  return "draft" in checked ? checked.draft : null;
}

/**
 * Reads the revision reply as readReportRevision does and names the reason when it cannot be used:
 * a cut reply, no rewritten section, a section tag that bounds no element or a section that moves
 * a heading, a rewrite that leaves a code fence open, and a draft over its stored bound. An asked
 * section the reply leaves out keeps its text, and a section that was not asked is ignored.
 */
export function checkReportRevision(
  reply: { raw: string; cut: boolean },
  sections: readonly string[],
  asked: ReadonlySet<number>,
): { draft: string } | { failure: ReviewFailure } {
  if (reply.cut) return { failure: "cut" };
  const elements = [...reply.raw.matchAll(SECTION_ELEMENT)];
  const count = (tag: RegExp): number => reply.raw.match(tag)?.length ?? 0;
  if (count(SECTION_OPENER) !== elements.length || count(SECTION_CLOSER) !== elements.length) {
    return { failure: "structure" };
  }
  const rewritten = new Map<number, string>();
  for (const [, digits, body] of elements) {
    const number = Number(digits);
    const original = sections[number - 1];
    const text = escapeReportHtml(unescapePromptText(body!)).trim();
    if (original === undefined || !asked.has(number) || text === "" || rewritten.has(number)) {
      continue;
    }
    const failure = sectionFailure(text, original);
    if (failure) return { failure };
    rewritten.set(number, text);
  }
  if (rewritten.size === 0) return { failure: "no-section" };
  const revised = replaceReportSections(sections, rewritten);
  return revised.length > MAX_REPORT_DRAFT_CHARS ? { failure: "too-long" } : { draft: revised };
}

/** Names why a text cannot stand where a section stood without changing the headings around it. */
function sectionFailure(text: string, original: string): ReviewFailure | null {
  if (closeOpenFence(text) !== text) return "open-fence";
  if (splitReportSections(text).length !== 1) return "structure";
  return startsWithHeading(text) === startsWithHeading(original) ? null : "structure";
}

function startsWithHeading(text: string): boolean {
  return text.trimStart().startsWith("## ");
}
