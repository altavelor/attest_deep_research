import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities, PageTagReader, VOID_TAG } from "./htmlText";
import { normalizeWithAnchors, type ImageTagSink } from "./images/imageAnchors";
import { markInlineMeaning } from "./inlineMarks";
import { OpenTags } from "./openTags";
import { dataTableSpans, tableText } from "./tableText";

const PARAGRAPH = /^(?:p|div|section|article|blockquote|pre|ul|ol|table|h[1-6])$/;
const LINE = /^(?:li|br|tr|dt|dd|option)$/;
const HEADING = /^h([1-6])$/;
const CODE_LINE_END = /^(?:p|div|li)$/;
const MAX_PAGE_TABLE_CHARS = 400_000;

/** Wraps the text of a `pre` element in a fence longer than any backtick run it contains. */
function fencedCode(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n");
  const first = text.search(/\S/);
  if (first < 0) return "";
  const body = text.slice(text.lastIndexOf("\n", first) + 1).trimEnd();
  let longest = 2;
  for (const [run] of body.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${body}\n${fence}`;
}

export function isPageTextBoundary(name: string): boolean {
  return (
    PARAGRAPH.test(name) || LINE.test(name) || name === "td" || name === "th" || name === "title"
  );
}

/** Renders ordinary HTML and ignores unmatched closing tags during the text pass. */
export function textWithoutTables(html: string, sink?: ImageTagSink): string {
  return renderText(html, new OpenTags(), sink);
}

/** Renders prose and recognised data tables in reading order. */
export function textWithTables(html: string, sink?: ImageTagSink): string {
  return renderText(html, undefined, sink);
}

/** Returns the offset of the last closing `pre` tag, so that an unclosed one opens no code block. */
function lastCodeEnd(html: string): number {
  let last = -1;
  if (/<pre/i.test(html)) {
    for (const match of html.matchAll(/<\/pre/gi)) last = match.index;
  }
  return last;
}

function plainText(raw: string): { text: string; visible: boolean } {
  const text = normalizeInlineWhitespace(raw);
  return { text, visible: text.length > 0 };
}

function renderText(html: string, open?: OpenTags, sink?: ImageTagSink): string {
  const blocks: string[] = [];
  let fragments: string[] = [];
  let heading = "";
  let separator = 0;
  let waiting = "";
  const emit = (text: string) => {
    if (!text) return;
    if (blocks.length) blocks.push("\n".repeat(separator));
    blocks.push(waiting + text);
    waiting = "";
    separator = 0;
  };
  const boundary = (lines: number) => {
    if (fragments.length) {
      const raw = fragments.join("");
      const { text, visible } = sink ? normalizeWithAnchors(raw) : plainText(raw);
      if (visible) emit(heading + text);
      else waiting += text;
      fragments = [];
    }
    heading = "";
    separator = Math.max(separator, lines);
  };
  let code: string[] | undefined;
  const endCode = () => {
    if (!code) return;
    emit(fencedCode(code.join("")));
    code = undefined;
    boundary(2);
  };
  const readCodeTag = (name: string, closing: boolean) => {
    if (name === "pre" && closing) {
      open?.close(name);
      endCode();
    } else if (name === "br" || (closing && CODE_LINE_END.test(name))) {
      if (name === "br" || !code!.at(-1)?.endsWith("\n")) code!.push("\n");
    }
  };
  const prose = (source: string) => {
    const part = markInlineMeaning(source, sink);
    let cursor = 0;
    const codeEnd = lastCodeEnd(part);
    const reader = new PageTagReader(part);
    while (reader.next()) {
      const { start, end, name, closing } = reader;
      if (start > cursor) (code ?? fragments).push(decodeHtmlEntities(part.slice(cursor, start)));
      cursor = end;
      if (code) {
        if (closing || !HEADING.test(name)) {
          readCodeTag(name, closing);
          continue;
        }
        endCode();
      }
      if (open && name && !VOID_TAG.has(name)) {
        if (closing) {
          if (!open.close(name)) continue;
        } else {
          open.add(name);
        }
      }
      if (name === "pre" && !closing && end <= codeEnd) {
        boundary(2);
        code = [];
      } else if (PARAGRAPH.test(name)) {
        boundary(2);
        const level = closing ? undefined : HEADING.exec(name)?.[1];
        if (level) heading = "#".repeat(Number(level)) + " ";
      } else if (LINE.test(name)) {
        boundary(1);
      } else if (name === "td" || name === "th" || name === "title") {
        fragments.push(" ");
      }
    }
    (code ?? fragments).push(decodeHtmlEntities(part.slice(cursor)));
    endCode();
  };

  let cursor = 0;
  let tableChars = MAX_PAGE_TABLE_CHARS;
  for (const { start, end } of open ? [] : dataTableSpans(html)) {
    prose(html.slice(cursor, start));
    boundary(2);
    const table = tableText(markInlineMeaning(html.slice(start, end)), tableChars);
    tableChars = Math.max(0, tableChars - table.length);
    emit(table);
    boundary(2);
    cursor = end;
  }
  prose(html.slice(cursor));
  boundary(0);
  if (waiting && blocks.length) blocks[blocks.length - 1] += waiting;
  return blocks.join("");
}
