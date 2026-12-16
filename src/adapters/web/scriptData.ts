import { PageTagReader } from "./htmlText";

type Cell = number | string | null;

export const SCRIPT_DATA_HEADING = "## Data from the page's scripts";

const MAX_TABLES = 5;
const MAX_ROWS = 500;
const MIN_ROWS = 5;
const MAX_COLUMNS = 12;
const MAX_STRING_CHARS = 600;
const MAX_SCANNED_ROWS = 20_000;
const MAX_LABEL_CHARS = 80;
const MAX_OUTPUT_CHARS = 40_000;
const MIN_YEAR = 1500;
const MAX_YEAR = 2100;
const MIN_TIMESTAMP_MS = 1e11;
const MAX_TIMESTAMP_MS = 4e12;
const DATE_LABEL = /^\d{4}(?:[-/.]\d{1,2}){0,2}/;
const NUMBER = /-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const SPACE = /\s*/y;
const SCRIPT_OPENING = /^<script(?![\w-])([^<>]*)>/i;
const SCRIPT_CLOSING = /<\/script\s*>$/i;
const SCRIPT_TYPE = /(?:^|\s)type\s*=\s*["']?([^"'\s>]*)/i;
const DATA_SCRIPT_TYPE =
  /^(?:module|(?:text|application)\/(?:x-)?(?:javascript|ecmascript|json))?$/i;

export interface ScriptBlock {
  attributes: string;
  code: string;
}

/**
 * Yields the closed script elements of a page. A script written inside a comment or inside an
 * attribute value of another tag is not one.
 */
export function* scriptBlocks(html: string): Iterable<ScriptBlock> {
  const reader = new PageTagReader(html);
  while (reader.next()) {
    if (!reader.unseen) continue;
    const token = html.slice(reader.start, reader.end);
    const opening = SCRIPT_OPENING.exec(token);
    const closing = opening && SCRIPT_CLOSING.exec(token);
    if (!opening || !closing) continue;
    yield { attributes: opening[1], code: token.slice(opening[0].length, closing.index) };
  }
}

/** Reads array literals of scalar rows from script source without evaluating anything. */
class LiteralReader {
  at = 0;

  constructor(private readonly code: string) {}

  table(start: number): Cell[][] | undefined {
    this.at = start;
    let rows = 0;
    return this.list(() => (++rows > MAX_SCANNED_ROWS ? undefined : this.row()));
  }

  private row(): Cell[] | undefined {
    let width = 0;
    return this.list(() => (++width > MAX_COLUMNS ? undefined : this.cell()));
  }

  private list<T>(item: () => T | undefined): T[] | undefined {
    if (this.code[this.at] !== "[") return undefined;
    this.at += 1;
    const items: T[] = [];
    for (;;) {
      this.skipSpace();
      if (this.code[this.at] === "]") break;
      const value = item();
      if (value === undefined) return undefined;
      items.push(value);
      this.skipSpace();
      if (this.code[this.at] === ",") this.at += 1;
      else if (this.code[this.at] !== "]") return undefined;
    }
    this.at += 1;
    return items;
  }

  private cell(): Cell | undefined {
    const quote = this.code[this.at];
    if (quote === '"' || quote === "'") return this.string(quote);
    if (this.code.startsWith("null", this.at)) {
      this.at += 4;
      return null;
    }
    NUMBER.lastIndex = this.at;
    const match = NUMBER.exec(this.code);
    if (!match) return undefined;
    this.at = NUMBER.lastIndex;
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : undefined;
  }

  private string(quote: string): string | undefined {
    const start = this.at + 1;
    const limit = Math.min(this.code.length, start + MAX_STRING_CHARS);
    for (let index = start; index < limit; index += 1) {
      if (this.code[index] === "\\") index += 1;
      else if (this.code[index] === quote) {
        this.at = index + 1;
        return this.code
          .slice(start, index)
          .replace(/\\u([0-9a-fA-F]{4})/g, (_escape, hex: string) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          );
      }
    }
    return undefined;
  }

  private skipSpace(): void {
    SPACE.lastIndex = this.at;
    SPACE.exec(this.code);
    this.at = SPACE.lastIndex;
  }
}

function ascending(values: readonly Cell[], min: number, max: number): boolean {
  return values.every(
    (value, index) =>
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= min &&
      value <= max &&
      (index === 0 || value > (values[index - 1] as number)),
  );
}

function label(value: Cell): string {
  return String(value ?? "")
    .replace(/<[^<>]*>/g, " ")
    .replace(/[\s|\\]+/g, " ")
    .trim()
    .slice(0, MAX_LABEL_CHARS);
}

/** Writes one literal as table lines if it looks like a data series: numbers under labels or dates. */
function seriesText(table: readonly Cell[][]): string | undefined {
  const header = table[0]?.every((cell) => typeof cell === "string") ? table[0] : undefined;
  const rows = header ? table.slice(1) : table;
  if (rows.length < MIN_ROWS) return undefined;
  const width = (header ?? rows[0]).length;
  if (width < 2) return undefined;
  const numeric = rows.every((row) => {
    const values = row.slice(1);
    return (
      row.length === width && row[0] !== null && values.every((value) => typeof value !== "string")
    );
  });
  if (!numeric || !rows.some((row) => row.slice(1).some((value) => value !== null))) {
    return undefined;
  }

  const first = rows.map((row) => row[0]);
  const timestamps = ascending(first, MIN_TIMESTAMP_MS, MAX_TIMESTAMP_MS);
  const dated =
    timestamps ||
    ascending(first, MIN_YEAR, MAX_YEAR) ||
    first.every((value) => typeof value === "string" && DATE_LABEL.test(value));
  if (!header && !dated) return undefined;

  const line = (row: readonly Cell[]) =>
    row
      .map((value, index) =>
        timestamps && index === 0
          ? new Date(value as number).toISOString().slice(0, 10)
          : label(value),
      )
      .join("|");
  const lines = rows.slice(0, MAX_ROWS).map(line);
  if (header) lines.unshift(header.map(label).join("|"));
  if (rows.length > MAX_ROWS) lines.push(`(${rows.length - MAX_ROWS} more rows omitted)`);
  return lines.join("\n");
}

function* seriesIn(code: string): Iterable<string> {
  const reader = new LiteralReader(code);
  const opening = /\[\s*\[/g;
  for (let match = opening.exec(code); match; match = opening.exec(code)) {
    const table = reader.table(match.index);
    opening.lastIndex = Math.max(match.index + 1, reader.at - 1);
    const text = table && seriesText(table);
    if (text) yield text;
  }
}

/**
 * Returns the chart series a page keeps as array literals in its inline scripts, as text tables
 * under one heading, or an empty string. The output is bounded in tables, rows and characters.
 */
export function embeddedSeries(html: string): string {
  if (!/<script/i.test(html)) return "";
  const tables = new Set<string>();
  let chars = 0;
  for (const { attributes, code } of scriptBlocks(html)) {
    if (!DATA_SCRIPT_TYPE.test(SCRIPT_TYPE.exec(attributes)?.[1] ?? "")) continue;
    for (const text of seriesIn(code)) {
      if (tables.has(text) || chars + text.length > MAX_OUTPUT_CHARS) continue;
      tables.add(text);
      chars += text.length;
      if (tables.size === MAX_TABLES) return rendered(tables);
    }
  }
  return tables.size > 0 ? rendered(tables) : "";
}

function rendered(tables: ReadonlySet<string>): string {
  return [SCRIPT_DATA_HEADING, ...tables].join("\n\n");
}
