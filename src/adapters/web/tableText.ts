import { normalizeInlineWhitespace } from "@shared";

import { MARKUP, decodeHtmlEntities, tagOf } from "./htmlText";

const MAX_TABLE_ROWS = 60;
const MAX_TABLE_COLUMNS = 8;
const MAX_DATA_CELL_CHARS = 300;
const MIN_DATA_ROWS = 2;
const MIN_DATA_ROW_CELLS = 2;
const PAGE_STRUCTURE = /^(?:h[1-6]|ul|ol|dl|menu|nav|article|section|form)$/;

interface TableSpan {
  start: number;
  end: number;
}

interface OpenTable {
  start: number;
  rowCells: number;
  fullRows: number;
  cellLength: number | null;
  textLength: number;
  structured: boolean;
  longCell: boolean;
  holdsData: boolean;
}

/**
 * Locates, in one pass, the closed tables that hold data: two or more rows of two or more filled
 * short cells, with no page structure and no other data table inside. Any other table stays ordinary
 * markup.
 */
export function dataTableSpans(html: string): TableSpan[] {
  const openTables: OpenTable[] = [];
  const spans: TableSpan[] = [];
  let copiedUpTo = 0;
  for (const match of html.matchAll(MARKUP)) {
    const table = openTables.at(-1);
    if (table) addText(table, renderedLength(html.slice(copiedUpTo, match.index)));
    copiedUpTo = match.index + match[0].length;
    const { closing, name } = tagOf(match[0]);
    if (name !== "table") {
      if (table) readTableTag(table, name, closing);
    } else if (!closing) {
      openTables.push(openTable(match.index));
    } else if (table) {
      openTables.pop();
      endRow(table);
      const data = match[0].endsWith(">") && holdsFigures(table);
      if (data) spans.push({ start: table.start, end: copiedUpTo });
      const parent = openTables.at(-1);
      if (parent) absorb(parent, table, data);
    }
  }
  return spans;
}

function openTable(start: number): OpenTable {
  return {
    start,
    rowCells: 0,
    fullRows: 0,
    cellLength: null,
    textLength: 0,
    structured: false,
    longCell: false,
    holdsData: false,
  };
}

function readTableTag(table: OpenTable, name: string, closing: boolean): void {
  if (name === "tr") {
    endRow(table);
  } else if (name === "td" || name === "th") {
    endCell(table);
    if (!closing) table.cellLength = 0;
  } else if (PAGE_STRUCTURE.test(name)) {
    table.structured = true;
  }
}

function endCell(table: OpenTable): void {
  if (table.cellLength) table.rowCells += 1;
  table.cellLength = null;
}

function endRow(table: OpenTable): void {
  endCell(table);
  if (table.rowCells >= MIN_DATA_ROW_CELLS) table.fullRows += 1;
  table.rowCells = 0;
}

/** Counts a run of text toward a table and its open cell, as the collapsed text will read. */
function addText(table: OpenTable, length: number): void {
  if (length === 0) return;
  const joined = (total: number) => (total === 0 ? length : total + 1 + length);
  table.textLength = joined(table.textLength);
  if (table.cellLength === null) return;
  table.cellLength = joined(table.cellLength);
  table.longCell ||= table.cellLength > MAX_DATA_CELL_CHARS;
}

function renderedLength(text: string): number {
  return normalizeInlineWhitespace(decodeHtmlEntities(text)).length;
}

function holdsFigures(table: OpenTable): boolean {
  const flawed = table.structured || table.longCell || table.holdsData;
  return !flawed && table.fullRows >= MIN_DATA_ROWS;
}

function absorb(parent: OpenTable, child: OpenTable, childHoldsFigures: boolean): void {
  parent.structured ||= child.structured;
  parent.holdsData ||= childHoldsFigures || child.holdsData;
  addText(parent, child.textLength);
}

/**
 * Turns the markup of one table into a line per row with cells joined by `|`, bounded in rows and
 * columns. A nested table is flattened into the cell that holds it, and a last line counts the rows
 * beyond the bound.
 */
export function tableText(tableHtml: string): string {
  const rows: string[] = [];
  let cells: string[] = [];
  let pieces: string[] = [];
  let insideCell = false;
  let depth = 0;
  const closeCell = () => {
    const value = normalizeInlineWhitespace(decodeHtmlEntities(pieces.join("")));
    if (insideCell || value) cells.push(value.replaceAll("|", "¦"));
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
    const { closing, name: tag } = tagOf(match[0]);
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
  const kept = rows.slice(0, MAX_TABLE_ROWS);
  if (rows.length > kept.length) kept.push(`(${rows.length - kept.length} more rows omitted)`);
  return kept.join("\n");
}
