import { markdownBlockLines } from "./markdownBlockLines";

export const LITERAL_TEXT_BREAK = "\u2060";

const CITATION_HANDLE_SOURCE = "[^\\]\\n\\s]{8,}";
const RENDERED_HANDLE_SOURCE = `[^\\]\\n\\s${LITERAL_TEXT_BREAK}]{8,}`;

/**
 * Shape of a rendered citation handle: a bracketed run of at least eight characters without spaces
 * or a word joiner. Ordinary prose holds spaces and host-written literal text a joiner, so both
 * survive while a stale handle does not.
 */
export const CITATION_TOKEN_SOURCE = `\\[(${RENDERED_HANDLE_SOURCE})\\]`;

export const MARKDOWN_CITATION_TOKEN_SOURCE = `\\[(${CITATION_HANDLE_SOURCE})\\]`;

const CITATION_HANDLE = new RegExp(`^${CITATION_HANDLE_SOURCE}$`);

export function isCitationHandle(token: string): boolean {
  return CITATION_HANDLE.test(token);
}

const MAX_CALLOUT_PREFIX = 64;

const QUOTE_LINE_PREFIX = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:>[ \t]*)+$/u;

/** Tells whether the bracket at `index` opens a callout marker such as `> [!note]`, never a citation. */
export function isCalloutMarker(text: string, index: number): boolean {
  if (!text.startsWith("[!", index)) return false;
  const behind = text.slice(Math.max(0, index - MAX_CALLOUT_PREFIX - 1), index);
  const lineBreak = behind.lastIndexOf("\n");
  if (lineBreak === -1 && index > MAX_CALLOUT_PREFIX) return false;
  return QUOTE_LINE_PREFIX.test(behind.slice(lineBreak + 1));
}

export const PRIOR_MARKER_SOURCE = "\\{\\{prior \\d+\\}\\}";

const PRIOR_MARKER = new RegExp(`^${PRIOR_MARKER_SOURCE}$`, "u");

/** Tells whether a bracket label is a marker the host put in place of an earlier branch's source. */
export function isPriorMarker(label: string): boolean {
  return PRIOR_MARKER.test(label);
}

export interface MarkdownCodeRange {
  start: number;
  end: number;
}

/** Locates Markdown code so citation processing leaves examples unchanged. */
export function markdownCodeRanges(text: string, includeContainers = false): MarkdownCodeRange[] {
  const ranges = includeContainers ? containerCodeRanges(text) : fencedCodeRanges(text);
  const inlineCode = includeContainers ? /(`+)(?!`)([^\r\n]*?)\1/gu : /(`+)(?!`)([^\n]*?)\1/gu;
  for (const match of text.matchAll(inlineCode)) {
    const start = match.index ?? 0;
    if (!isMarkdownCodeIndex(start, ranges)) {
      ranges.push({ start, end: start + match[0].length });
    }
  }
  return ranges.sort((left, right) => left.start - right.start);
}

/** Locates Markdown tables outside code, including the line breaks within and after each table. */
export function markdownTableRanges(text: string): MarkdownCodeRange[] {
  const ranges: MarkdownCodeRange[] = [];
  let header: { start: number; container: number; columns: number } | undefined;
  let table: { range: MarkdownCodeRange; container: number } | undefined;

  for (const { start, end, content, container, kind } of markdownBlockLines(text)) {
    if (kind !== "content") {
      header = undefined;
      table = undefined;
      continue;
    }

    const { cells, hasPipe } = splitTableRow(content);
    if (table?.container === container && hasPipe) {
      table.range.end = end;
      continue;
    }

    table = undefined;
    if (
      header?.container === container &&
      header.columns === cells.length &&
      cells.every((cell) => /^:?-+:?$/u.test(cell.trim()))
    ) {
      const range = { start: header.start, end };
      ranges.push(range);
      table = { range, container };
      header = undefined;
    } else {
      header =
        hasPipe && cells.length > 0 ? { start, container, columns: cells.length } : undefined;
    }
  }
  return ranges;
}

/** Splits a table row into its cells at unescaped pipes and reports whether the row holds any. */
export function splitTableRow(content: string): { cells: string[]; hasPipe: boolean } {
  const row = content.trim();
  const cells: string[] = [];
  let start = 0;
  for (const match of row.matchAll(/\\.|(\|)/gu)) {
    if (!match[1]) continue;
    if (match.index > 0) cells.push(row.slice(start, match.index));
    start = match.index + 1;
  }
  if (start < row.length) cells.push(row.slice(start));
  return { cells, hasPipe: start > 0 };
}

function containerCodeRanges(text: string): MarkdownCodeRange[] {
  const ranges: MarkdownCodeRange[] = [];
  for (const { start, end, kind } of markdownBlockLines(text)) {
    if (kind !== "fenced" && kind !== "indented") continue;
    const previous = ranges.at(-1);
    if (previous?.end === start) previous.end = end;
    else ranges.push({ start, end });
  }
  return ranges;
}

function fencedCodeRanges(text: string): MarkdownCodeRange[] {
  const ranges: MarkdownCodeRange[] = [];
  let open: { start: number; marker: "`" | "~"; length: number } | null = null;
  let lineStart = 0;

  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    if (!open) {
      const opener = line.match(/^ {0,3}(`{3,}|~{3,})/u)?.[1];
      if (opener) {
        open = {
          start: lineStart,
          marker: opener[0] as "`" | "~",
          length: opener.length,
        };
      }
    } else if (isClosingFence(line, open.marker, open.length)) {
      ranges.push({ start: open.start, end: newline === -1 ? lineEnd : lineEnd + 1 });
      open = null;
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }

  if (open) ranges.push({ start: open.start, end: text.length });
  return ranges;
}

function isClosingFence(line: string, marker: "`" | "~", minimumLength: number): boolean {
  const candidate = line.match(/^ {0,3}(`+|~+)[ \t]*$/u)?.[1];
  return candidate !== undefined && candidate[0] === marker && candidate.length >= minimumLength;
}

export function isMarkdownCodeIndex(index: number, ranges: readonly MarkdownCodeRange[]): boolean {
  return ranges.some((range) => index >= range.start && index < range.end);
}
