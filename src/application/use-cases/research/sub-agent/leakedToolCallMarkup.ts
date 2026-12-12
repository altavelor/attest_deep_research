import { CATALOGUE_TOOL_NAMES } from "@core/agent";
import { markdownCodeRanges, stripPseudoToolCalls } from "@core/research";

const LEAKED_TOOL_CALL_MARKUP =
  /<\|?\s*(?:tool_calls?|function_calls?|(?:antml:)?invoke|tool_call)\b|\binvoke\s+name\s*=/i;

const SCANNED_CHARS = 4_000;

/** Tells whether the start of a reply holds tool-call markup outside Markdown code. */
export function looksLikeLeakedToolCall(text: string): boolean {
  const head = text.slice(0, SCANNED_CHARS);
  return (
    stripPseudoToolCalls(head, CATALOGUE_TOOL_NAMES).toolNames.length > 0 ||
    LEAKED_TOOL_CALL_MARKUP.test(outsideCode(head))
  );
}

function outsideCode(text: string): string {
  let prose = "";
  let copied = 0;
  for (const { start, end } of markdownCodeRanges(text)) {
    prose += `${text.slice(copied, start)} `;
    copied = Math.max(copied, end);
  }
  return prose + text.slice(copied);
}
