import { CATALOGUE_TOOL_NAMES } from "@core/agent";
import { findPseudoToolCalls } from "@core/research";
import { replyCodeRanges } from "./replyCodeRanges";
import { callBlockSpans, callTags, withoutSpans, type TextSpan } from "./toolCallTags";

export const SUBSTANTIAL_PROSE_CHARS = 200;

const SCANNED_CHARS = 4_000;
const HIDDEN = "¤";

export interface ToolCallCut {
  text: string;
  toolNames: string[];
  cut: boolean;
  leaked: boolean;
}

/**
 * Cuts the tool calls written outside Markdown code in the first `scanned` characters of a reply,
 * and tells whether a short reply holding this markup answers nothing. A reply that is nothing but
 * code is judged by what the code holds and is never edited.
 */
export function cutToolCalls(text: string, scanned = scanEnd(text)): ToolCallCut {
  const head = text.slice(0, scanned);
  const { code, unclosedOpeners } = replyCodeRanges(text, head.length);
  if (code.length > 0 && hidden(head, code).replaceAll(HIDDEN, "").trim() === "") {
    const bodies = code.map((range) => range.body).join("\n");
    const inside = cutCalls(bodies, bodies.length, []);
    return inside.leaked && inside.text.trim().length < SUBSTANTIAL_PROSE_CHARS
      ? inside
      : { text, toolNames: [], cut: false, leaked: false };
  }
  return cutCalls(text, head.length, [...code, ...unclosedOpeners]);
}

/**
 * Returns a reply without its tool calls, or null when the markup leaves less than a substantial
 * stretch of prose, so the reply answers nothing.
 */
export function replyWithoutToolCalls(text: string): string | null {
  const reply = cutToolCalls(text);
  return reply.leaked && reply.text.trim().length < SUBSTANTIAL_PROSE_CHARS ? null : reply.text;
}

/** Tells whether a reply is tool-call markup with nothing substantial beside it. */
export function looksLikeLeakedToolCall(text: string): boolean {
  return replyWithoutToolCalls(text) === null;
}

/** Ends the scan at a line break where one is near, so no line is split. */
function scanEnd(text: string): number {
  if (text.length <= SCANNED_CHARS) return text.length;
  const lineBreak = text.indexOf("\n", SCANNED_CHARS);
  return lineBreak === -1 || lineBreak > 2 * SCANNED_CHARS ? SCANNED_CHARS : lineBreak + 1;
}

/**
 * Finds the calls in a copy of the text where code and merely named tags are blanked out at their
 * own length, then cuts the found spans from the text itself.
 */
function cutCalls(text: string, length: number, code: readonly TextSpan[]): ToolCallCut {
  const visible = hidden(text.slice(0, length), code);
  const tags = callTags(visible);
  const named = tags
    .filter((tag) => !tag.closing && !tag.callShaped)
    .flatMap((tag) => (tag.closer ? [tag, tag.closer] : [tag]))
    .map(({ start }) => ({ start, end: start + 1 }));
  const calls = hidden(visible, named);
  const { spans, toolNames } = findPseudoToolCalls(calls, CATALOGUE_TOOL_NAMES);
  const removed = [...spans, ...callBlockSpans(calls, tags)];
  return {
    text: withoutSpans(text, removed),
    toolNames,
    cut: removed.length > 0,
    leaked: removed.length > 0 || tags.some((tag) => tag.callShaped || !tag.continuesSentence),
  };
}

/** Blanks the ranges out with a character that no tool-call scanner reads, keeping every offset. */
function hidden(text: string, ranges: readonly TextSpan[]): string {
  let result = "";
  let copied = 0;
  for (const { start, end } of [...ranges].sort((left, right) => left.start - right.start)) {
    if (start < copied) continue;
    result += text.slice(copied, start) + HIDDEN.repeat(end - start);
    copied = end;
  }
  return result + text.slice(copied);
}
