import { markdownBlockLines } from "../markdownBlockLines";

/**
 * Splits a report into sections that each start at a top-level `## ` heading outside a fenced
 * block. Non-blank text before the first heading is a section of its own, and the pieces joined
 * give the original text back.
 */
export function splitReportSections(markdown: string): string[] {
  if (markdown === "") return [];
  const headings: number[] = [];
  for (const line of markdownBlockLines(markdown)) {
    if (line.container === 0 && line.kind !== "fenced" && line.content.startsWith("## ")) {
      headings.push(line.start);
    }
  }
  if (headings.length === 0) return [markdown];
  const starts = markdown.slice(0, headings[0]).trim() === "" ? headings : [0, ...headings];
  starts[0] = 0;
  return starts.map((start, index) => markdown.slice(start, starts[index + 1]));
}

/**
 * Puts each rewritten text in place of the section with that number, counted from 1. Numbers
 * outside the list and blank texts change nothing, and a replaced section keeps one empty line
 * before the next heading.
 */
export function replaceReportSections(
  sections: readonly string[],
  rewritten: ReadonlyMap<number, string>,
): string {
  return sections
    .map((section, index) => {
      const text = rewritten.get(index + 1)?.trim();
      if (!text) return section;
      const last = index === sections.length - 1;
      return last ? `${text}${section.slice(section.trimEnd().length)}` : `${text}\n\n`;
    })
    .join("");
}

/** Lists the numbers, counted from 1, of the sections that hold another text in the draft after than before. */
export function changedReportSections(
  before: readonly string[],
  after: readonly string[],
): number[] {
  return after.flatMap((text, index) => (text === before[index] ? [] : [index + 1]));
}
