import { markdownCodeBlocks } from "@core/research";

const INLINE_CODE = /(`{1,16})(?!`)([^\r\n]{0,1000}?)\1/gu;
const CALL_FENCE_INFOS: ReadonlySet<string> = new Set(["tool_code", "tool_call"]);

interface CodeRange {
  start: number;
  end: number;
  body: string;
}

export interface ReplyCode {
  code: CodeRange[];
  unclosedOpeners: CodeRange[];
}

/**
 * Lists the code that can hide tool-call markup in the first `length` characters of a reply: closed
 * blocks and inline spans, apart from unclosed fence openers. Closed `tool_code` and `tool_call`
 * fences are calls themselves, so they are no code here.
 */
export function replyCodeRanges(text: string, length: number): ReplyCode {
  const code: CodeRange[] = [];
  const unclosedOpeners: CodeRange[] = [];
  let scanned = 0;
  const readInline = (end: number): void => {
    for (const match of text.slice(scanned, Math.min(end, length)).matchAll(INLINE_CODE)) {
      const start = scanned + match.index;
      code.push({ start, end: start + match[0].length, body: match[2] });
    }
  };
  for (const block of markdownCodeBlocks(text)) {
    if (block.start >= length) break;
    readInline(block.start);
    const end = withoutLineBreak(text, Math.min(block.end, length));
    const info = block.info?.split(/\s/u, 1)[0]?.toLowerCase() ?? "";
    if (!block.closed) {
      const openerEnd = withoutLineBreak(text, Math.min(block.openerEnd, length));
      unclosedOpeners.push({ start: block.start, end: openerEnd, body: "" });
      scanned = block.openerEnd;
      continue;
    }
    if (!CALL_FENCE_INFOS.has(info)) {
      code.push({ start: block.start, end, body: block.body.join("\n") });
    }
    scanned = block.end;
  }
  readInline(length);
  return { code: code.sort((left, right) => left.start - right.start), unclosedOpeners };
}

function withoutLineBreak(text: string, end: number): number {
  let position = end;
  while (text[position - 1] === "\n" || text[position - 1] === "\r") position -= 1;
  return position;
}
