import { normalizeInlineWhitespace } from "@shared";

import { MARKUP, decodeHtmlEntities, tagAttributes, tagOf } from "./htmlText";

const MAX_TABLE_ROWS = 500;
const MAX_TABLE_COLUMNS = 24;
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
  if (!/<table(?![\w-])/i.test(html)) return [];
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

interface CarriedCell {
  value: string;
  rows: number;
}

/**
 * Reads how many columns and rows the opening tag of a cell covers, within the table bounds. The
 * attributes are read one by one, so text quoted in another attribute is never taken for a span.
 */
function cellSpan(tag: string): { columns: number; rows: number } {
  const span = { columns: 1, rows: 1 };
  for (const [attribute, value] of tagAttributes(tag)) {
    if (attribute !== "colspan" && attribute !== "rowspan") continue;
    const count = Number.parseInt(value, 10) || 1;
    const column = attribute === "colspan";
    const bound = column ? MAX_TABLE_COLUMNS : MAX_TABLE_ROWS;
    span[column ? "columns" : "rows"] = Math.min(Math.max(1, count), bound);
  }
  return span;
}

/**
 * Turns the markup of one table into a line per row with cells joined by `|`, bounded in rows and
 * columns, keeping every value under its header where cells span. A nested table is flattened into
 * the cell that holds it, and closing lines count the columns and the rows beyond the bounds. Rows
 * stop once `maxChars` is spent, because spanning cells can repeat their text into every row.
 */
export function tableText(tableHtml: string, maxChars: number): string {
  const kept: string[] = [];
  let rowCount = 0;
  let chars = 0;
  let cells: string[] = [];
  let pieces: string[] = [];
  let insideCell = false;
  let depth = 0;
  let span = { columns: 1, rows: 1 };
  let ownCells = 0;
  let widest = 0;
  const carried = new Map<number, CarriedCell>();
  const placeCarried = () => {
    for (let cell = carried.get(cells.length); cell; cell = carried.get(cells.length)) {
      if (--cell.rows === 0) carried.delete(cells.length);
      cells.push(cell.value);
    }
  };
  const placeCell = (value: string) => {
    placeCarried();
    for (let offset = 0; offset < span.columns; offset += 1) {
      const text = offset === 0 ? value : "";
      if (span.rows > 1 && cells.length < MAX_TABLE_COLUMNS) {
        carried.set(cells.length, { value: text, rows: span.rows - 1 });
      }
      cells.push(text);
    }
    ownCells += 1;
  };
  const closeCell = () => {
    const value = normalizeInlineWhitespace(decodeHtmlEntities(pieces.join("")));
    if (insideCell || value) placeCell(value.replaceAll("|", "¦"));
    pieces = [];
    insideCell = false;
    span = { columns: 1, rows: 1 };
  };
  const keepRow = () => {
    rowCount += 1;
    if (kept.length === MAX_TABLE_ROWS || chars >= maxChars) return;
    const line = cells.slice(0, MAX_TABLE_COLUMNS).join("|");
    chars += line.length + 1;
    if (chars <= maxChars + 1) kept.push(line);
  };
  const closeRow = () => {
    closeCell();
    if (ownCells > 0) {
      const last = Math.max(-1, ...carried.keys());
      while (cells.length <= last) {
        if (carried.has(cells.length)) placeCarried();
        else cells.push("");
      }
    }
    ownCells = 0;
    widest = Math.max(widest, cells.length);
    if (cells.some(Boolean)) keepRow();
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
      if (!closing) span = cellSpan(match[0]);
    }
  }
  pieces.push(tableHtml.slice(copiedUpTo));
  closeRow();
  const omittedRows = rowCount - kept.length;
  if (widest > MAX_TABLE_COLUMNS) kept.push(`(${widest - MAX_TABLE_COLUMNS} more columns omitted)`);
  if (omittedRows > 0) kept.push(`(${omittedRows} more rows omitted)`);
  return kept.join("\n");
}
