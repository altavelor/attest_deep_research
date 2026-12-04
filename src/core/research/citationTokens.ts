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

/** Locates fenced and inline Markdown code so citation processing leaves examples unchanged. */
export function markdownCodeRanges(text: string): MarkdownCodeRange[] {
  const ranges = fencedCodeRanges(text);
  for (const match of text.matchAll(/(`+)(?!`)([^\n]*?)\1/gmu)) {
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
  const codeRanges = fencedCodeRanges(text, true);
  let codeIndex = 0;
  let header: { start: number; quoteDepth: number } | undefined;
  let table: { range: MarkdownCodeRange; quoteDepth: number } | undefined;

  for (const match of text.matchAll(/([^\n]*)(?:\n|$)/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    if (start === end) break;

    while (codeIndex < codeRanges.length && codeRanges[codeIndex].end <= start) codeIndex++;
    const { content, quoteDepth } = stripBlockQuotePrefix(match[1]);
    if (
      (codeIndex < codeRanges.length && codeRanges[codeIndex].start <= start) ||
      /^(?: {4}| {0,3}\t)/u.test(content)
    ) {
      header = undefined;
      table = undefined;
      continue;
    }

    const hasPipe = content.includes("|");
    if (table?.quoteDepth === quoteDepth && hasPipe) {
      table.range.end = end;
      continue;
    }

    table = undefined;
    if (header?.quoteDepth === quoteDepth && isTableDelimiter(content)) {
      const range = { start: header.start, end };
      ranges.push(range);
      table = { range, quoteDepth };
      header = undefined;
    } else {
      header = hasPipe ? { start, quoteDepth } : undefined;
    }
  }
  return ranges;
}

function isTableDelimiter(line: string): boolean {
  const cells = line
    .trim()
    .replace(/^\||\|$/gu, "")
    .split("|");
  return cells.every((cell) => /^:?-+:?$/u.test(cell.trim()));
}

function stripBlockQuotePrefix(line: string): { content: string; quoteDepth: number } {
  const prefix = line.match(/^(?: {0,3}>[ \t]?)+/u)?.[0] ?? "";
  return {
    content: line.slice(prefix.length).replace(/\r$/u, ""),
    quoteDepth: prefix.match(/>/gu)?.length ?? 0,
  };
}

function fencedCodeRanges(text: string, includeBlockQuotes = false): MarkdownCodeRange[] {
  const ranges: MarkdownCodeRange[] = [];
  let open: { start: number; marker: "`" | "~"; length: number; quoteDepth: number } | null = null;
  let lineStart = 0;

  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const { content, quoteDepth } = includeBlockQuotes
      ? stripBlockQuotePrefix(line)
      : { content: line, quoteDepth: 0 };
    if (open && quoteDepth < open.quoteDepth) {
      ranges.push({ start: open.start, end: lineStart });
      open = null;
    }

    if (!open) {
      const opener = content.match(/^ {0,3}(`{3,}|~{3,})/u)?.[1];
      if (opener) {
        open = {
          start: lineStart,
          marker: opener[0] as "`" | "~",
          length: opener.length,
          quoteDepth,
        };
      }
    } else if (
      quoteDepth === open.quoteDepth &&
      isClosingFence(content, open.marker, open.length)
    ) {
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
