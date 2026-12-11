import { markdownBlockLines, type MarkdownBlockLine } from "./markdownBlockLines";
import { markdownTableRanges, splitTableRow } from "./citationTokens";

/**
 * Removes every table column whose body cells are all empty, together with its header and separator
 * cells. A table left without columns disappears unless a body row holds text beyond the header
 * width. Header-only tables and code stay unchanged.
 */
export function dropEmptyTableColumns(markdown: string): string {
  const ranges = markdownTableRanges(markdown);
  if (ranges.length === 0) return markdown;

  const lines = [...markdownBlockLines(markdown)];
  let result = "";
  let copied = 0;
  for (const range of ranges) {
    const rows = lines.filter((line) => line.start >= range.start && line.end <= range.end);
    result += markdown.slice(copied, range.start) + rewriteTable(markdown, rows, range);
    copied = range.end;
  }
  return result + markdown.slice(copied);
}

function rewriteTable(
  markdown: string,
  rows: readonly MarkdownBlockLine[],
  range: { start: number; end: number },
): string {
  const original = markdown.slice(range.start, range.end);
  if (rows.length < 3) return original;

  const parsed = rows.map((row) => splitTableRow(row.content).cells);
  const columns = parsed[0].length;
  const dropped = new Set<number>();
  for (let column = 0; column < columns; column++) {
    if (parsed.slice(2).every((cells) => (cells[column] ?? "").trim() === "")) dropped.add(column);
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
