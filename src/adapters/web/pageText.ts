import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities, MARKUP, tagOf } from "./htmlText";
import { dataTableSpans, tableText } from "./tableText";

const PARAGRAPH = /^(?:p|div|section|article|blockquote|pre|ul|ol|table|h[1-6])$/;
const LINE = /^(?:li|br|tr|dt|dd)$/;
const HEADING = /^h([1-6])$/;

/** Renders prose and recognised data tables in reading order. */
export function textWithTables(html: string): string {
  const blocks: string[] = [];
  let fragments: string[] = [];
  let heading = "";
  let separator = 0;
  const emit = (text: string) => {
    if (!text) return;
    if (blocks.length) blocks.push("\n".repeat(separator));
    blocks.push(text);
    separator = 0;
  };
  const boundary = (lines: number) => {
    const text = normalizeInlineWhitespace(fragments.join(""));
    if (text) emit(heading + text);
    fragments = [];
    heading = "";
    separator = Math.max(separator, lines);
  };
  const prose = (part: string) => {
    let cursor = 0;
    for (const match of part.matchAll(MARKUP)) {
      if (!match[0].endsWith(">")) continue;
      fragments.push(decodeHtmlEntities(part.slice(cursor, match.index)));
      cursor = match.index + match[0].length;
      const { closing, name } = tagOf(match[0]);
      if (PARAGRAPH.test(name)) {
        boundary(2);
        const level = closing ? undefined : HEADING.exec(name)?.[1];
        if (level) heading = "#".repeat(Number(level)) + " ";
      } else if (LINE.test(name)) {
        boundary(1);
      } else if (name === "td" || name === "th" || name === "title") {
        fragments.push(" ");
      }
    }
    fragments.push(decodeHtmlEntities(part.slice(cursor)));
  };

  let cursor = 0;
  for (const { start, end } of dataTableSpans(html)) {
    prose(html.slice(cursor, start));
    boundary(2);
    emit(tableText(html.slice(start, end)));
    boundary(2);
    cursor = end;
  }
  prose(html.slice(cursor));
  boundary(0);
  return blocks.join("");
}
