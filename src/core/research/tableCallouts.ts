import { markdownTableRanges } from "./citationTokens";
import { markdownBlockLines, type MarkdownBlockLine } from "./markdownBlockLines";

const COLLAPSED_HEAD = /^(\[![\w-]+\])-/u;

/**
 * Expands every collapsed callout that holds a table, as figures the reader came for must not be
 * hidden. A collapsed callout without a table, such as the working of a calculation, stays closed.
 */
export function openTableCallouts(markdown: string): string {
  const tables = new Set(markdownTableRanges(markdown).map(({ start }) => start));
  const folds: number[] = [];
  let head: { quote: number; fold: number } | undefined;
  for (const line of markdownBlockLines(markdown)) {
    if (head && !line.quotePath.some(({ id }) => id === head?.quote)) head = undefined;
    const fold = foldPosition(markdown, line);
    if (fold !== undefined) {
      head = { quote: line.quotePath.at(-1)!.id, fold };
    } else if (head && tables.has(line.start)) {
      folds.push(head.fold);
      head = undefined;
    }
  }
  return folds.reduceRight(
    (text, fold) => `${text.slice(0, fold)}+${text.slice(fold + 1)}`,
    markdown,
  );
}

/** Finds the `-` of a collapsed callout heading that opens a quote line. */
function foldPosition(markdown: string, line: MarkdownBlockLine): number | undefined {
  if (line.quotePath.length === 0 || line.kind === "fenced") return undefined;
  const marker = COLLAPSED_HEAD.exec(line.content)?.[1];
  return marker === undefined
    ? undefined
    : markdown.indexOf(line.content, line.start) + marker.length;
}
