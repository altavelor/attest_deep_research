import type {
  IndexChunkReadOptions,
  IndexChunkReadResult,
  IndexSectionOutline,
  IndexSectionReadOptions,
  IndexSectionReadResult,
  IndexSourceOutline,
} from "@application/ports";
import type { ChatWebPageFragment } from "@core/chat/chatWebPage";
import { splitsSurrogatePair, wholeCharRange } from "@core/web";
import {
  findLastFragment,
  invalidPageCursor,
  pageSource,
  pageVersionTag,
  shownHeadingPath,
  type OpenedChatWebPage,
} from "./ChatWebPageScope";

const MAX_OUTLINE_SECTIONS = 200;

type ReadChunk = IndexChunkReadResult["chunks"][number];

/** Returns the greatest end among fragments, as a fragment may lie inside the one before it. */
function greatestEnd(fragments: readonly ChatWebPageFragment[]): number {
  return fragments.reduce((end, fragment) => Math.max(end, fragment.end), 0);
}

/** Cuts a range to a length without separating a surrogate pair. */
function cutEnd(text: string, start: number, end: number, maxChars: number): number {
  const cut = Math.min(end, start + maxChars);
  return splitsSurrogatePair(text, cut) && cut - 1 > start ? cut - 1 : cut;
}

/** Names the position in a section where a later read of a page continues. */
export function sectionCursor(offset: number, versionTag: string): string {
  return `${offset}@${versionTag}`;
}

/** Returns one continuous stretch of a page as a read chunk, anchored at one of its fragments. */
function readChunk(
  page: OpenedChatWebPage,
  anchor: ChatWebPageFragment,
  range: { start: number; end: number },
  whole: { start: number; end: number },
  among: readonly ChatWebPageFragment[],
  extra: { own?: { offset: number; text: string }; cursorTag?: string },
): ReadChunk {
  const spans = among
    .filter((fragment) => fragment.end > range.start && fragment.start < range.end)
    .map(({ ordinal, start, end }) => ({ ordinal, start, end }));
  const first = spans[0] ?? anchor;
  const last = spans.at(-1) ?? anchor;
  return {
    chunkId: anchor.id,
    sourcePath: page.record.url,
    chunkIndex: first.ordinal,
    lastChunkIndex: last.ordinal,
    text: page.text.slice(range.start, range.end),
    charCount: whole.end - whole.start,
    truncated: range.start > whole.start || range.end < whole.end,
    source: pageSource(page.record),
    page: {
      offset: range.start,
      ordinal: anchor.ordinal,
      fragmentCount: anchor.count,
      headingPath: shownHeadingPath(page.record, anchor.headingPath),
      ...(anchor.pdfPage !== undefined ? { pdfPage: anchor.pdfPage } : {}),
      spans,
      ...extra,
    },
  };
}

/**
 * Reads a fragment with its neighbours as one stretch of the page. When the stretch is longer than
 * allowed, the named fragment gets the room first, then the text before it.
 */
export function readPageChunk(
  page: OpenedChatWebPage,
  index: number,
  { before, after, maxChars }: IndexChunkReadOptions,
): IndexChunkReadResult {
  const target = page.fragments[index];
  const neighbours = page.fragments.slice(Math.max(0, index - before), index + after + 1);
  const whole = wholeCharRange(page.text, neighbours[0].start, greatestEnd(neighbours));
  let { start } = whole;
  if (whole.end - whole.start > maxChars) {
    const spare = Math.max(0, maxChars - (target.end - target.start));
    start = Math.max(whole.start, target.start - spare);
    if (splitsSurrogatePair(page.text, start)) start += 1;
  }
  const end = cutEnd(page.text, start, whole.end, maxChars);
  const named = wholeCharRange(page.text, target.start, target.end);
  const offset = Math.max(start, named.start);
  const own = { offset, text: page.text.slice(offset, Math.min(end, named.end)) };
  return { chunks: [readChunk(page, target, { start, end }, whole, neighbours, { own })] };
}

/**
 * Returns the run of fragments around one that share its headings, and, without headings, its PDF
 * page.
 */
function sectionAround(
  fragments: readonly ChatWebPageFragment[],
  index: number,
): readonly ChatWebPageFragment[] {
  const key = sectionKey(fragments[index]);
  let first = index;
  while (first > 0 && sectionKey(fragments[first - 1]) === key) first -= 1;
  let last = index;
  while (last + 1 < fragments.length && sectionKey(fragments[last + 1]) === key) last += 1;
  return fragments.slice(first, last + 1);
}

function sectionKey({ headingPath, pdfPage }: ChatWebPageFragment): string {
  return JSON.stringify([headingPath, headingPath.length ? null : (pdfPage ?? null)]);
}

/** Reads the section of a fragment from its start, or from where a cursor left it. */
export function readPageSection(
  page: OpenedChatWebPage,
  index: number,
  { maxChars, cursor }: IndexSectionReadOptions,
): IndexSectionReadResult {
  const section = sectionAround(page.fragments, index);
  const whole = wholeCharRange(page.text, section[0].start, greatestEnd(section));
  const tag = pageVersionTag(page.record);
  let start = whole.start;
  if (cursor !== undefined) {
    const [offset, issuedFor] = cursor.split("@");
    start = Number(offset);
    if (
      issuedFor !== tag ||
      !Number.isSafeInteger(start) ||
      !(start > whole.start && start < whole.end) ||
      splitsSurrogatePair(page.text, start)
    ) {
      throw invalidPageCursor();
    }
  }
  const end = cutEnd(page.text, start, whole.end, maxChars);
  const anchor = findLastFragment(section, (fragment) => fragment.start <= start) ?? section[0];
  const chunk = readChunk(page, anchor, { start, end }, whole, section, { cursorTag: tag });
  return {
    headingPath: shownHeadingPath(page.record, section[0].headingPath),
    sourcePath: page.record.url,
    chunkStart: section[0].ordinal,
    chunkEnd: section.at(-1)!.ordinal,
    chunks: [{ ...chunk, truncated: end < whole.end }],
    ...(end < whole.end ? { nextCursor: sectionCursor(end, tag) } : {}),
  };
}

/** Maps the headings, and PDF pages without headings, of a page to its fragment ranges. */
export function pageOutlineOf(
  page: OpenedChatWebPage,
  maxSections = MAX_OUTLINE_SECTIONS,
): IndexSourceOutline {
  const sections: IndexSectionOutline[] = [];
  let openKey: string | undefined;
  let covered = 0;
  for (const fragment of page.fragments) {
    const gained = Math.max(0, fragment.end - Math.max(fragment.start, covered));
    covered = Math.max(covered, fragment.end);
    const key = sectionKey(fragment);
    const section = sections.at(-1);
    if (section && key === openKey) {
      section.chunkEnd = fragment.ordinal;
      section.chunkCount += 1;
      section.charCount += gained;
      continue;
    }
    openKey = key;
    const { headingPath, pdfPage, ordinal } = fragment;
    const heading = headingPath.at(-1);
    sections.push({
      headingPath: shownHeadingPath(page.record, headingPath),
      title:
        heading !== undefined
          ? page.record.mcp
            ? `Section ${sections.length + 1}`
            : heading
          : pdfPage !== undefined
            ? `Page ${pdfPage}`
            : page.record.title,
      level: headingPath.length,
      chunkStart: ordinal,
      chunkEnd: ordinal,
      chunkCount: 1,
      charCount: gained,
      ...(pdfPage !== undefined ? { pdfPage } : {}),
    });
  }
  const listed = sections.slice(0, Math.min(maxSections, MAX_OUTLINE_SECTIONS));
  return {
    sourcePath: page.record.url,
    title: page.record.title,
    kind: "web",
    chunkCount: page.fragments.length,
    charCount: page.text.length,
    sections: listed,
    ...(listed.length < sections.length
      ? { omittedSections: sections.length - listed.length }
      : {}),
  };
}
