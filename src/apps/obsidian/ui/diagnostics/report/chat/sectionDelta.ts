import type { PromptSectionMark } from "@core/diagnosticsPromptTypes";
import { contentLines, lineDelta } from "./promptDelta";
import type { PromptSectionSpan, SectionChange } from "./types";

/**
 * Cuts a prompt text into one span per section mark, the last span running to the end of the text,
 * and drops the whitespace that ends each span. A mark outside the text or not after the previous one is skipped, and a text without usable
 * marks has no spans.
 */
export function sectionSpans(
  text: string,
  marks: readonly PromptSectionMark[] | undefined,
): PromptSectionSpan[] | undefined {
  const starts: PromptSectionMark[] = [];
  for (const mark of marks ?? []) {
    const last = starts.at(-1);
    if (mark.start >= 0 && mark.start < text.length && (!last || mark.start > last.start)) {
      starts.push(mark);
    }
  }
  if (starts.length === 0) return undefined;
  return starts.map((mark, index) => {
    const sectionText = text.slice(mark.start, starts[index + 1]?.start).trimEnd();
    return { id: mark.id, text: sectionText, chars: sectionText.length };
  });
}

/**
 * Compares the sections of a prompt with those of the previous one by id, ignoring the separator
 * that ends a section. Returns one record per new section in order, then one removed record for each previous section the new prompt lacks;
 * without a previous prompt every section is new.
 */
export function sectionChanges(
  previous: readonly PromptSectionSpan[] | null,
  next: readonly PromptSectionSpan[],
): SectionChange[] {
  const before = new Map((previous ?? []).map((span) => [span.id, span]));
  const ids = new Set(next.map((span) => span.id));
  const changes = next.map((span): SectionChange => {
    const old = before.get(span.id);
    if (!old)
      return { id: span.id, state: "new", chars: span.chars, added: contentLines(span.text) };
    if (old.text.trimEnd() === span.text.trimEnd())
      return { id: span.id, state: "same", chars: span.chars, added: [] };
    return {
      id: span.id,
      state: "changed",
      chars: span.chars,
      added: lineDelta(old.text, span.text).added,
    };
  });
  const removed = (previous ?? [])
    .filter((span) => !ids.has(span.id))
    .map((span): SectionChange => ({
      id: span.id,
      state: "removed",
      chars: span.chars,
      added: [],
    }));
  return [...changes, ...removed];
}
