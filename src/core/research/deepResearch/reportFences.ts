import { markdownBlockLines, type MarkdownBlockLine } from "../markdownBlockLines";

export const MAX_REPORT_BLOCK_CHARS = 8_000;

interface ReportFence {
  start: number;
  bodyStart: number;
  reader: ReportFenceReader;
  container: number;
  lines: string[];
}

export interface ReportFenceReader {
  maxBodyChars?: number;
  read(body: string | undefined): string | { lasting: string } | { keep: true } | void;
}

/**
 * Removes recognized report fences and keeps the Markdown blocks around them separate. Text a
 * reader returns replaces a top-level fence; a nested fence leaves nothing, except that lasting
 * text is placed after its list or quote, and a fence the reader keeps stays as written.
 */
export function stripReportFences(
  markdown: string,
  readers: ReadonlyMap<string, ReportFenceReader>,
): string {
  const report: string[] = [];
  const detached: string[] = [];
  let copied = 0;
  let open: ReportFence | undefined;
  let previousLine: MarkdownBlockLine | undefined;

  const finishFence = (end: number, bodyEnd?: number) => {
    if (!open) return;
    report.push(markdown.slice(copied, open.start));
    copied = end;
    const complete =
      bodyEnd !== undefined &&
      bodyLength(markdown, open.bodyStart, bodyEnd) <= (open.reader.maxBodyChars ?? Infinity);
    const replacement = open.reader.read(complete ? open.lines.join("\n") : undefined);
    if (typeof replacement === "object" && "keep" in replacement) {
      copied = open.start;
      previousLine = undefined;
      open = undefined;
      return;
    }
    const content = typeof replacement === "object" ? replacement.lasting : replacement;
    if (typeof content === "string" && open.container === 0) {
      report.push(content);
      previousLine = undefined;
    } else if (typeof replacement === "object") {
      detached.push(`\n${replacement.lasting}`);
    }
    open = undefined;
  };

  for (const line of markdownBlockLines(markdown)) {
    if (open && open.container !== line.container) finishFence(line.start);
    if (line.container === 0 && detached.length > 0) {
      report.push(markdown.slice(copied, line.start), ...detached.splice(0));
      copied = line.start;
      previousLine = undefined;
    }
    if (open) {
      if (line.fenceEnd) finishFence(line.end, line.start);
      else if (line.end - open.bodyStart <= (open.reader.maxBodyChars ?? Infinity) + 2) {
        open.lines.push(line.content);
      }
    } else {
      const language = line.fenceStart?.split(/\s+/u, 1)[0];
      const reader = language === undefined ? undefined : readers.get(language);
      if (reader) {
        open = {
          start: line.start,
          bodyStart: line.end,
          container: line.container,
          lines: [],
          reader,
        };
        continue;
      }
      if (
        previousLine &&
        previousLine.end < line.start &&
        previousLine.content.trim() !== "" &&
        line.content.trim() !== ""
      ) {
        report.push(blockSeparator(markdown, previousLine, line));
      }
      previousLine = line;
    }
  }
  finishFence(markdown.length);
  return report.join("") + markdown.slice(copied) + detached.join("");
}

/** Closes a top-level code fence a cut text left open, so text appended after it is not code. */
export function closeOpenFence(markdown: string): string {
  let marker: string | undefined;
  for (const line of markdownBlockLines(markdown)) {
    if (line.container !== 0 || line.kind !== "fenced") continue;
    if (line.fenceStart !== undefined) marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line.content)?.[1];
    else if (line.fenceEnd) marker = undefined;
  }
  return marker === undefined ? markdown : `${markdown}\n${marker}`;
}

function blockSeparator(
  markdown: string,
  previous: MarkdownBlockLine,
  next: MarkdownBlockLine,
): string {
  const ending = markdown.slice(previous.end - 2, previous.end).match(/(?:\r\n|[\r\n])$/u)?.[0];
  let sharedPrefixEnd = 0;
  for (const [index, quote] of next.quotePath.entries()) {
    if (previous.quotePath[index]?.id !== quote.id) break;
    sharedPrefixEnd = quote.prefixEnd;
  }
  return next.containerPrefix.slice(0, sharedPrefixEnd).trimEnd() + (ending ?? "\n");
}

function bodyLength(markdown: string, start: number, end: number): number {
  if (end > start && markdown[end - 1] === "\n") end -= 1;
  if (end > start && markdown[end - 1] === "\r") end -= 1;
  return end - start;
}
