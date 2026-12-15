import type { MarkdownCodeRange } from "../citationTokens";

const LINE = /([^\r\n]*)(?:\r\n|[\r\n]|$)/gu;
const BLANK_LINE = /^(?:[ \t]*|(?: {0,3}>)+[ \t]*)$/u;
const INDENTED_LINE = /^(?: {4}|\t)/u;
const LIST_OR_FOOTNOTE = /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)|\[\^)/u;
const FENCE_OPENER =
  /^([ \t]*(?:(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))[ \t]*)*)(`{3,}(?=[^`]*$)|~{3,})/u;
const LATE_ORDERED_ITEM = /(?:^|\D)(?!0*1[.)])\d+[.)]/u;
const TABLE_DELIMITER = /^(?=[^\r\n]*-)[ \t>|:-]+$/mu;
const UNESCAPED_PIPE = /(?:^|[^\\])\|/u;
const BACKTICK_RUN = /`+/gu;
const INLINE_TOKEN =
  /\\.|<https?:\/\/[^\s<>]*>|\]\((?:[^`()<>"'\\]|\([^`()<>"'\\]*\))*\)|\]\(|\]\[[^\]]*`|(`+)/giu;

interface Line {
  start: number;
  end: number;
  content: string;
}

/**
 * Locates the Markdown that renders as code for certain, so that escaping may leave it unchanged.
 * A span is exempt only if no construct can reach it from an earlier line, and nothing is exempt
 * from the first fence whose extent depends on list or quote structure. Indented code counts only
 * on request, after a blank line and before any list.
 */
export function certainCodeRanges(text: string, includeIndented = false): MarkdownCodeRange[] {
  const lines = readLines(text);
  const ranges: MarkdownCodeRange[] = [];
  const hasTable = TABLE_DELIMITER.test(text);
  let unsettled = false;
  let afterBlank = true;
  let mayIndent = includeIndented;

  for (let index = 0; index < lines.length; index++) {
    const { start, end, content } = lines[index];
    const blank = BLANK_LINE.test(content);
    const indented: boolean = mayIndent && afterBlank && INDENTED_LINE.test(content);
    const opener = indented ? null : FENCE_OPENER.exec(content);
    mayIndent &&= !LIST_OR_FOOTNOTE.test(content);

    if (opener) {
      const [, prefix = "", marker = ""] = opener;
      const lazy = !afterBlank && LATE_ORDERED_ITEM.test(prefix);
      const tableHeader =
        content.includes("|") && TABLE_DELIMITER.test(lines[index + 1]?.content ?? "");
      const last = lazy || tableHeader ? undefined : fenceEnd(lines, index, prefix, marker);
      if (last === undefined || (unsettled && INDENTED_LINE.test(prefix))) break;
      ranges.push({ start, end: lines[last].end });
      index = last;
      unsettled = false;
      afterBlank = false;
      continue;
    }

    if (indented) ranges.push({ start, end });
    else if (!blank && !unsettled) {
      unsettled = collectLineSpans(content, start, hasTable, ranges);
    }
    if (blank) unsettled = false;
    afterBlank = blank || indented;
  }
  return ranges;
}

function readLines(text: string): Line[] {
  return [...text.matchAll(LINE)]
    .filter((match) => match[0] !== "")
    .map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      content: match[1],
    }));
}

/**
 * Returns the last line of a fence that ends there however its containers are read. An unclosed
 * fence qualifies only at the start of its line.
 */
function fenceEnd(
  lines: readonly Line[],
  opening: number,
  prefix: string,
  marker: string,
): number | undefined {
  const bodyPrefix = prefix.replace(/[^ \t>]/gu, " ");
  const indent = prefix === "" ? " {0,3}" : "[ \\t>]*";
  const closer = new RegExp(`^${indent}${marker[0]}{${marker.length},}[ \\t]*$`, "u");
  for (let index = opening + 1; index < lines.length; index++) {
    const { content } = lines[index];
    if (closer.test(content)) {
      return prefix === "" || content === bodyPrefix + marker ? index : undefined;
    }
    const blankInside = BLANK_LINE.test(content) && !bodyPrefix.includes(">");
    if (!content.startsWith(bodyPrefix) && !blankInside) return undefined;
  }
  return prefix === "" ? lines.length - 1 : undefined;
}

/** Adds the code spans closed on their own line and tells whether a construct may reach past it. */
function collectLineSpans(
  line: string,
  lineStart: number,
  hasTable: boolean,
  ranges: MarkdownCodeRange[],
): boolean {
  const tokens = new RegExp(INLINE_TOKEN);
  let unsettled = false;
  for (let match = tokens.exec(line); match; match = tokens.exec(line)) {
    const [token, run] = match;
    if (run === undefined) {
      if (token === "](" || token.startsWith("][")) return true;
      continue;
    }
    const end = closingRunEnd(line, tokens.lastIndex, run.length);
    if (end === undefined) {
      unsettled = true;
      continue;
    }
    if (hasTable && UNESCAPED_PIPE.test(line.slice(match.index, end))) return true;
    ranges.push({ start: lineStart + match.index, end: lineStart + end });
    tokens.lastIndex = end;
  }
  return unsettled;
}

function closingRunEnd(line: string, from: number, length: number): number | undefined {
  const runs = new RegExp(BACKTICK_RUN);
  runs.lastIndex = from;
  for (let run = runs.exec(line); run; run = runs.exec(line)) {
    if (run[0].length === length) return runs.lastIndex;
  }
  return undefined;
}
