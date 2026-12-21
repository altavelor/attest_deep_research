const CONTEXT_CHARS = 160;
const SCAN_CHARS = 4_000;
const HEADING_LINE = /^\s{0,3}#{1,6}(?:\s|$)/;
const EMBED_SYNTAX = /!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g;
const PARAGRAPH_BREAK = /\n[ \t]*\r?\n/;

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
 * most 160 characters each, without crossing a heading line or reading far from the reference.
 */
export function markdownImageNeighbours(
  source: string,
  start: number,
  end: number,
): { before?: string; after?: string } {
  let before: string | undefined;
  const preceding = source.slice(Math.max(0, start - SCAN_CHARS), start).split(PARAGRAPH_BREAK);
  for (const paragraph of preceding.reverse()) {
    const { text, stopped } = afterLastHeading(paragraph);
    const found = readable(text);
    if (found) {
      before = found.slice(-CONTEXT_CHARS);
      break;
    }
    if (stopped) break;
  }

  let after: string | undefined;
  const following = source.slice(end, end + SCAN_CHARS).split(PARAGRAPH_BREAK);
  for (const paragraph of following) {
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
