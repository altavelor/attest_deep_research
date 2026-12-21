import { IMAGE_EXTRACTION_LIMITS } from "@core/media";

const CONTEXT_CHARS = 160;
const SCAN_CHARS = 1_000;
const HEADING_LINE = /^\s{0,3}#{1,6}(?:\s|$)/;
const EMBED_SYNTAX = /!\[\[[^\]\n]{0,400}\]\]|!\[[^\]\n]{0,400}\]\([^)\n]{0,400}\)/g;
const PARAGRAPH_BREAK = /\n[ \t]*\r?\n/;

export interface ContextBudget {
  remaining: number;
}

export function newContextBudget(): ContextBudget {
  return { remaining: IMAGE_EXTRACTION_LIMITS.maxContextScanChars };
}

function readable(paragraph: string): string {
  return paragraph.replace(EMBED_SYNTAX, " ").replace(/\s+/g, " ").trim();
}

function afterLastHeading(paragraph: string): { text: string; stopped: boolean } {
  const lines = paragraph.split(/\r?\n/);
  const heading = lines.findLastIndex((line) => HEADING_LINE.test(line));
  return heading === -1
    ? { text: paragraph, stopped: false }
    : { text: lines.slice(heading + 1).join("\n"), stopped: true };
}

function beforeFirstHeading(paragraph: string): { text: string; stopped: boolean } {
  const lines = paragraph.split(/\r?\n/);
  const heading = lines.findIndex((line) => HEADING_LINE.test(line));
  return heading === -1
    ? { text: paragraph, stopped: false }
    : { text: lines.slice(0, heading).join("\n"), stopped: true };
}

/**
 * Takes the nearest non-empty paragraph before and after an image reference in Markdown source, at
 * most 160 characters each, without crossing a heading line. The characters read for it are drawn
 * from the budget of the document, so a file with very many references stays cheap to scan.
 */
export function markdownImageNeighbours(
  source: string,
  start: number,
  end: number,
  budget: ContextBudget,
): { before?: string; after?: string } {
  const windowBefore = source.slice(Math.max(0, start - SCAN_CHARS), start);
  const windowAfter = source.slice(end, end + SCAN_CHARS);
  if (budget.remaining < windowBefore.length + windowAfter.length) return {};
  budget.remaining -= windowBefore.length + windowAfter.length;

  let before: string | undefined;
  for (const paragraph of windowBefore.split(PARAGRAPH_BREAK).reverse()) {
    const { text, stopped } = afterLastHeading(paragraph);
    const found = readable(text);
    if (found) {
      before = found.slice(-CONTEXT_CHARS);
      break;
    }
    if (stopped) break;
  }

  let after: string | undefined;
  for (const paragraph of windowAfter.split(PARAGRAPH_BREAK)) {
    const { text, stopped } = beforeFirstHeading(paragraph);
    const found = readable(text);
    if (found) {
      after = found.slice(0, CONTEXT_CHARS);
      break;
    }
    if (stopped) break;
  }
  return { ...(before ? { before } : {}), ...(after ? { after } : {}) };
}
