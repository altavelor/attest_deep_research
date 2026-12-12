import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities } from "./htmlText";

const MAX_TABLE_ROWS = 60;
const MAX_TABLE_COLUMNS = 8;

const TABLE_TAG = /<(\/?)table(?![\w-])[^>]*>?/gi;
const MARKUP = /<[a-z!/?][^>]*>?/gi;
const TAG_NAME = /^<(\/?)([a-z][\w-]*)/i;

interface TableSpan {
  start: number;
  end: number;
}

/** Locates the outermost closed tables of a page; an unclosed table tag stays ordinary markup. */
export function tableSpans(html: string): TableSpan[] {
  const openings: number[] = [];
  const spans: TableSpan[] = [];
  for (const match of html.matchAll(TABLE_TAG)) {
    if (!match[1]) {
      openings.push(match.index);
      continue;
    }
    const start = openings.pop();
    if (start === undefined || !match[0].endsWith(">")) continue;
    while (spans.length > 0 && spans[spans.length - 1]!.start > start) spans.pop();
    spans.push({ start, end: match.index + match[0].length });
  }
  return spans;
}

/**
 * Turns the markup of one table into a line per row with cells joined by `|`, bounded in rows and
 * columns. A nested table is flattened into the cell that holds it.
 */
export function tableText(tableHtml: string): string {
  const rows: string[] = [];
  let cells: string[] = [];
  let pieces: string[] = [];
  let insideCell = false;
  let depth = 0;
  const closeCell = () => {
    const value = normalizeInlineWhitespace(decodeHtmlEntities(pieces.join("")));
    if (insideCell || value) cells.push(value);
    pieces = [];
    insideCell = false;
  };
  const closeRow = () => {
    closeCell();
    if (cells.some(Boolean)) rows.push(cells.slice(0, MAX_TABLE_COLUMNS).join("|"));
    cells = [];
  };

  let copiedUpTo = 0;
  for (const match of tableHtml.matchAll(MARKUP)) {
    pieces.push(tableHtml.slice(copiedUpTo, match.index), " ");
    copiedUpTo = match.index + match[0].length;
    const [, closing, name = ""] = TAG_NAME.exec(match[0]) ?? [];
    const tag = name.toLowerCase();
    if (tag === "table") {
      const outermost = closing ? --depth === 0 : ++depth === 1;
      if (outermost) closeRow();
    } else if (depth > 1) {
      continue;
    } else if (tag === "tr") {
      closeRow();
    } else if (tag === "td" || tag === "th") {
      closeCell();
      insideCell = !closing;
    }
  }
  pieces.push(tableHtml.slice(copiedUpTo));
  closeRow();
  return rows.slice(0, MAX_TABLE_ROWS).join("\n");
}
