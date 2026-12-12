import { CATALOGUE_TOOL_NAMES } from "@core/agent";
import { stripPseudoToolCalls } from "@core/research";
import { replyCodeRanges } from "./replyCodeRanges";
import { cutToolTagBlocks, mentionedToolTags } from "./toolCallTags";

export const SUBSTANTIAL_PROSE_CHARS = 200;

const SCANNED_CHARS = 4_000;
const PLACEHOLDER = /(\d+)/gu;

export interface ToolCallCut {
  text: string;
  toolNames: string[];
  cut: boolean;
}

/**
 * Cuts the tool-call markup written outside Markdown code from the first `scanned` characters of a
 * reply. A reply that is nothing but code is judged by what the code holds and is never edited.
 */
export function cutToolCalls(text: string, scanned = scanEnd(text)): ToolCallCut {
  const head = text.slice(0, scanned);
  const { code, unclosedOpeners } = replyCodeRanges(text, head.length);
  if (code.length > 0 && masked(head, code).text.replace(PLACEHOLDER, "").trim() === "") {
    const inside = cutVisible(code.map((range) => range.body).join("\n"));
    return inside.cut && inside.text.trim().length < SUBSTANTIAL_PROSE_CHARS
      ? inside
      : { text, toolNames: [], cut: false };
  }
  const hidden = masked(head, [...code, ...unclosedOpeners]);
  const visible = cutVisible(hidden.text);
  if (!visible.cut) return { text, toolNames: [], cut: false };
  const kept = visible.text.replace(
    PLACEHOLDER,
    (whole, index: string) => hidden.saved[Number(index)] ?? whole,
  );
  const lineBreak = head.endsWith("\n") && !kept.endsWith("\n") ? "\n" : "";
  const rest = text.slice(head.length);
  return { ...visible, text: rest ? `${kept}${lineBreak}${rest}` : kept };
}

/**
 * Returns a reply without its tool-call markup, or null when the markup leaves less than a
 * substantial stretch of prose, so the reply answers nothing.
 */
export function replyWithoutToolCalls(text: string): string | null {
  const reply = cutToolCalls(text);
  return reply.cut && reply.text.trim().length < SUBSTANTIAL_PROSE_CHARS ? null : reply.text;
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

function cutVisible(text: string): ToolCallCut {
  const mentions = masked(text, mentionedToolTags(text), "", "");
  const calls = stripPseudoToolCalls(mentions.text, CATALOGUE_TOOL_NAMES);
  const tags = cutToolTagBlocks(calls.text);
  return {
    text: tags.text.replace(
      /(\d+)/gu,
      (whole, index: string) => mentions.saved[Number(index)] ?? whole,
    ),
    toolNames: calls.toolNames,
    cut: calls.toolNames.length > 0 || tags.cut,
  };
}

/** Swaps each range for a numbered placeholder that no tool-call scanner reads. */
function masked(
  text: string,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  opening = "",
  closing = "",
): { text: string; saved: string[] } {
  const saved: string[] = [];
  let result = "";
  let copied = 0;
  for (const { start, end } of [...ranges].sort((left, right) => left.start - right.start)) {
    if (start < copied) continue;
    result += `${text.slice(copied, start)}${opening}${saved.length}${closing}`;
    saved.push(text.slice(start, end));
    copied = end;
  }
  return { text: result + text.slice(copied), saved };
}
