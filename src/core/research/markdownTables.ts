import { markdownBlockLines, type MarkdownBlockLine } from "./markdownBlockLines";
import { markdownTableRanges, splitTableRow } from "./citationTokens";

interface TableText {
  range: { start: number; end: number };
  rows: readonly MarkdownBlockLine[];
  parsed: readonly string[][];
}

/**
 * Removes every table column whose body cells are all empty, together with its header and separator
 * cells; with `before`, the text ahead of an edit, only columns that edit emptied go. A table left
 * without columns disappears unless a body row holds text beyond the header width.
 */
export function dropEmptyTableColumns(markdown: string, before?: string): string {
  const tables = tablesOf(markdown);
  if (tables.length === 0) return markdown;

  const earlier = before === undefined ? undefined : tablesOf(before);
  if (earlier && earlier.length !== tables.length) return markdown;

  let result = "";
  let copied = 0;
  tables.forEach((table, index) => {
    const rewritten = rewriteTable(markdown, table, earlier?.[index]);
    result += markdown.slice(copied, table.range.start) + rewritten;
    copied = table.range.end;
  });
  return result + markdown.slice(copied);
}

function tablesOf(markdown: string): TableText[] {
  const ranges = markdownTableRanges(markdown);
  if (ranges.length === 0) return [];

  const lines = [...markdownBlockLines(markdown)];
  let next = 0;
  return ranges.map((range) => {
    while (next < lines.length && lines[next].start < range.start) next += 1;
    const first = next;
    while (next < lines.length && lines[next].end <= range.end) next += 1;
    const rows = lines.slice(first, next);
    return { range, rows, parsed: rows.map((row) => splitTableRow(row.content).cells) };
  });
}

function emptyColumns({ parsed }: TableText): Set<number> {
  const empty = new Set(parsed[0].keys());
  for (const cells of parsed.slice(2)) {
    cells.forEach((cell, column) => {
      if (cell.trim() !== "") empty.delete(column);
    });
  }
  return empty;
}

function rewriteTable(markdown: string, table: TableText, earlier: TableText | undefined): string {
  const { range, rows, parsed } = table;
  const original = markdown.slice(range.start, range.end);
  if (rows.length < 3) return original;

  const columns = parsed[0].length;
  const dropped = emptyColumns(table);
  if (earlier) {
    if (earlier.parsed[0].length !== columns) return original;
    for (const column of emptyColumns(earlier)) dropped.delete(column);
  }
  if (dropped.size === 0) return original;
  if (dropped.size === columns) {
    const overflows = parsed
      .slice(2)
      .some((cells) => cells.slice(columns).some((cell) => cell.trim() !== ""));
    return overflows ? original : "";
  }

  return rows
    .map((row, index) => {
      const kept = parsed[index].filter((_, column) => !dropped.has(column));
      const lineBreak = markdown.slice(row.start, row.end).match(/(?:\r\n|[\r\n])$/u)?.[0] ?? "";
      return `${row.containerPrefix}| ${kept.map((cell) => cell.trim()).join(" | ")} |${lineBreak}`;
    })
    .join("");
}
