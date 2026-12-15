import { backtracksWithoutBound, createIndexMatcher, matchesInChunk } from "@adapters/indexing";
import { RetrieverRefusal } from "@application/contracts";
import type { FindInIndexMatch, FindInIndexOptions, IndexCursorPage } from "@application/ports";
import { interleave } from "@core/retrieval";
import { wholeCharRange } from "@core/web";
import {
  invalidPageCursor,
  pageNotInSession,
  pageSource,
  pageVersionTag,
  type ChatWebPageScope,
  type OpenedChatWebPage,
} from "./ChatWebPageScope";

const CONTEXT_CHARS = 120;
export const MAX_PAGE_MATCHES = 5_000;

interface PageFindMatch {
  match: FindInIndexMatch;
  cursor: string;
}

/** Matches each fragment of a page, reporting once an occurrence that two fragments share. */
function matchesInPage(
  page: OpenedChatWebPage,
  matcher: NonNullable<ReturnType<typeof createIndexMatcher>>,
  room: number,
): PageFindMatch[] {
  const found: PageFindMatch[] = [];
  const seen = new Set<string>();
  const tag = pageVersionTag(page.record);
  const source = pageSource(page.record);
  for (const { id, ordinal, start, text } of page.fragments) {
    const row = { id, chunkIndex: ordinal, text, source };
    for (const match of matchesInChunk({ row }, page.record.url, matcher, room - found.length)) {
      const from = start + match.start;
      const to = start + match.end;
      if (seen.has(`${from}:${to}`)) continue;
      seen.add(`${from}:${to}`);
      const around = wholeCharRange(
        page.text,
        Math.max(0, from - CONTEXT_CHARS),
        Math.min(page.text.length, to + CONTEXT_CHARS),
      );
      const passage = { offset: around.start, text: page.text.slice(around.start, around.end) };
      found.push({
        match: { ...match, context: passage.text.replace(/\s+/g, " ").trim(), passage },
        cursor: `${from}@${tag}@${page.record.evidenceId}`,
      });
    }
    if (found.length >= room) break;
  }
  return found;
}

/**
 * Finds a literal or regular expression in the visible pages. A named page does not narrow the
 * search: its matches are listed in turn with those of the other pages. A regular expression that
 * can backtrack without bound is refused, and at most 5,000 matches are collected in all.
 */
export async function findInPageFragments(
  scope: ChatWebPageScope,
  options: FindInIndexOptions,
): Promise<IndexCursorPage<FindInIndexMatch>> {
  await scope.settle(options.sourcePath, options.signal);
  const pages = await scope.pages();
  const named =
    options.sourcePath === undefined ? undefined : scope.named(pages, options.sourcePath);
  if (options.sourcePath !== undefined && !named) {
    throw options.cursor === undefined ? pageNotInSession() : invalidPageCursor();
  }
  if (options.mode === "regex" && backtracksWithoutBound(options.pattern)) {
    throw new RetrieverRefusal(
      "pattern-too-costly",
      "This regular expression can take very long on a page; use a literal or a simpler pattern.",
    );
  }
  const matcher = options.pattern ? createIndexMatcher(options) : null;
  if (!matcher) return { items: [], totalCount: 0 };

  const preferred: PageFindMatch[] = [];
  const others: PageFindMatch[] = [];
  let collected = 0;
  for (const record of pages) {
    const page = await scope.open(record);
    if (!page) continue;
    const target = record === named ? preferred : others;
    for (const found of matchesInPage(page, matcher, MAX_PAGE_MATCHES - collected)) {
      target.push(found);
      collected += 1;
    }
    if (collected >= MAX_PAGE_MATCHES) break;
  }
  const matches = interleave([preferred, others]);
  const start =
    options.cursor === undefined
      ? 0
      : matches.findIndex((entry) => entry.cursor === options.cursor);
  if (start < 0) throw invalidPageCursor();
  const next = matches[start + options.limit];
  return {
    items: matches.slice(start, start + options.limit).map((entry) => entry.match),
    totalCount: matches.length,
    ...(next ? { nextCursor: next.cursor } : {}),
  };
}
