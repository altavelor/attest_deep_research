import { trimToBoundary } from "./pageSearch";

export const MAX_PDF_PAGES = 200;
const MAX_HEADING_CHARS = 120;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/s;
const MARKED_HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/s;
const HEADING_UNDERLINE = /^ {0,3}(=+|-{3,})$/;
const BLOCK_START = /^(?: {4}|\t| {0,3}(?:[-*+>|]|\d+[.)]\s))/;
const PDF_PAGE_LINE = /^\[page (\d+)\]$/gm;

export interface PagePosition {
  headingPath: string[];
  pdfPage?: number;
}

interface PageHeading {
  offset: number;
  level: number;
  title: string;
}

/** Writes the line that opens one PDF page in the stored text of a page. */
export function pdfPageMarker(pageNumber: number): string {
  return `[page ${pageNumber}]`;
}

/** Rewrites the lines of extracted PDF text that would otherwise pass for page markers. */
export function escapePdfPageMarkers(text: string): string {
  return text.replace(PDF_PAGE_LINE, "(page $1)");
}

/**
 * Tells which headings, outermost first, and which PDF page are in force at each offset of a page
 * text. Offsets must be ascending; page markers are read only when `pdfPages` is set.
 */
export function pagePositions(
  text: string,
  offsets: readonly number[],
  options: { pdfPages: boolean },
): PagePosition[] {
  const headings = markdownHeadings(text);
  const markers = options.pdfPages ? pdfPageStarts(text) : [];
  const open: PageHeading[] = [];
  let heading = 0;
  let marker = 0;
  return offsets.map((offset) => {
    for (; heading < headings.length && headings[heading].offset <= offset; heading += 1) {
      const next = headings[heading];
      while (open.length && open.at(-1)!.level >= next.level) open.pop();
      open.push(next);
    }
    while (marker < markers.length && markers[marker].offset <= offset) marker += 1;
    const headingPath = open.map((entry) => entry.title);
    return marker ? { headingPath, pdfPage: markers[marker - 1].pageNumber } : { headingPath };
  });
}

/** Returns the offset of the first page marker a fetched PDF can have, or undefined without one. */
export function firstPdfPageMarkerOffset(text: string): number | undefined {
  return pdfPageStarts(text)[0]?.offset;
}

/** Lists the page markers whose number a fetched PDF can have. */
function pdfPageStarts(text: string): Array<{ offset: number; pageNumber: number }> {
  return Array.from(text.matchAll(PDF_PAGE_LINE), (match) => ({
    offset: match.index,
    pageNumber: Number(match[1]),
  })).filter(({ pageNumber }) => pageNumber >= 1 && pageNumber <= MAX_PDF_PAGES);
}

/** Lists the markdown headings of a text, marked or underlined, outside fenced code. */
function markdownHeadings(text: string): PageHeading[] {
  const found: PageHeading[] = [];
  let fence: string | undefined;
  let title: { offset: number; text: string } | undefined;
  let afterBreak = true;
  let offset = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const [, run, rest] = FENCE_LINE.exec(line) ?? [];
    if (fence) {
      if (run?.startsWith(fence) && !rest) fence = undefined;
    } else if (run && !(run.startsWith("`") && rest.includes("`"))) {
      fence = run;
      title = undefined;
    } else {
      const marked = MARKED_HEADING.exec(line);
      const underline = title && HEADING_UNDERLINE.exec(line);
      if (marked) {
        const name = boundedTitle(marked[2]).replace(/[ \t]+#+$/, "");
        found.push({ offset, level: marked[1].length, title: name });
      } else if (underline) {
        const level = underline[1].startsWith("=") ? 1 : 2;
        found.push({ offset: title!.offset, level, title: boundedTitle(title!.text) });
      }
      title =
        afterBreak && line && !marked && !BLOCK_START.test(line)
          ? { offset, text: line }
          : undefined;
      afterBreak = !line || Boolean(marked) || Boolean(underline);
    }
    offset += raw.length + 1;
  }
  return found;
}

function boundedTitle(title: string): string {
  const line = title.replace(/[\p{Cc}\u2028\u2029]/gu, " ");
  return line.slice(0, trimToBoundary(line, MAX_HEADING_CHARS)).trim();
}
