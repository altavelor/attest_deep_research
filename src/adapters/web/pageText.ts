import { normalizeInlineWhitespace } from "@shared";

import { decodeHtmlEntities, PageTagReader, VOID_TAG } from "./htmlText";
import { dataTableSpans, tableText } from "./tableText";

const PARAGRAPH = /^(?:p|div|section|article|blockquote|pre|ul|ol|table|h[1-6])$/;
const LINE = /^(?:li|br|tr|dt|dd)$/;
const HEADING = /^h([1-6])$/;

export function isPageTextBoundary(name: string): boolean {
  return (
    PARAGRAPH.test(name) || LINE.test(name) || name === "td" || name === "th" || name === "title"
  );
}

interface OpenTagRun {
  name: string;
  depth: number;
  parent?: OpenTagRun;
  previous?: OpenTagRun;
}

/** Matches closes while using one frame for consecutive nested openings of the same tag. */
class OpenTags {
  private top?: OpenTagRun;
  private readonly byName = new Map<string, OpenTagRun>();

  add(name: string): void {
    if (this.top?.name === name) {
      this.top.depth += 1;
      return;
    }
    const run = { name, depth: 1, parent: this.top, previous: this.byName.get(name) };
    this.top = run;
    this.byName.set(name, run);
  }

  close(name: string): boolean {
    const match = this.byName.get(name);
    if (!match) return false;

    while (this.top !== match) this.pop();
    match.depth -= 1;
    if (match.depth === 0) this.pop();
    return true;
  }

  private pop(): void {
    const run = this.top!;
    this.top = run.parent;
    if (run.previous) this.byName.set(run.name, run.previous);
    else this.byName.delete(run.name);
  }
}

/** Renders ordinary HTML and ignores unmatched closing tags during the text pass. */
export function textWithoutTables(html: string): string {
  return renderText(html, new OpenTags());
}

/** Renders prose and recognised data tables in reading order. */
export function textWithTables(html: string): string {
  return renderText(html);
}

function renderText(html: string, open?: OpenTags): string {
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
    if (fragments.length) {
      const text = normalizeInlineWhitespace(fragments.join(""));
      if (text) emit(heading + text);
      fragments = [];
    }
    heading = "";
    separator = Math.max(separator, lines);
  };
  const prose = (part: string) => {
    let cursor = 0;
    const reader = new PageTagReader(part);
    while (reader.next()) {
      const { start, end, name, closing } = reader;
      if (start > cursor) fragments.push(decodeHtmlEntities(part.slice(cursor, start)));
      cursor = end;
      if (open && name && !VOID_TAG.has(name)) {
        if (closing) {
          if (!open.close(name)) continue;
        } else {
          open.add(name);
        }
      }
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
  for (const { start, end } of open ? [] : dataTableSpans(html)) {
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
