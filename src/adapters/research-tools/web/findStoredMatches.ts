import type { ChatWebPages } from "@application/ports";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { findInText, MIN_FIND_CONTEXT, type PageMatch, type PageSearchMode } from "@core/web";
import type { StoredText } from "./PageSearchTools";

const MATCH_OVERHEAD_CHARS = 200;
export const MAX_LISTED_URL_CHARS = 200;

export interface FindMatch {
  page: StoredText;
  offset: number;
  score: number;
  text: string;
}

interface FindOptions {
  input: { mode: PageSearchMode; query: string; limit: number; context: number };
  pages: readonly ChatWebPageRecord[];
  read(id: string): Promise<StoredText | undefined>;
  webPages: ChatWebPages;
  hosts?: readonly string[];
  signal?: AbortSignal;
  filterIds: boolean;
  preferred?: ReadonlySet<string>;
  budget: number;
}

export async function findStoredMatches(options: FindOptions) {
  const { input, pages, read, budget, preferred } = options;
  let matches: FindMatch[];
  let wordsOnly = false;
  let narrow: (match: FindMatch) => FindMatch;
  if (input.mode === "literal") {
    const texts = await Promise.all(pages.map((page) => read(page.evidenceId)));
    const found = texts.flatMap((page) =>
      page
        ? findInText(page.text, input.query, "literal", input.context).map((match) =>
            literalMatch(page, match),
          )
        : [],
    );
    matches = alternate(splitByPreference(found, (match) => match.page.evidenceId, preferred));
    narrow = (match) => narrowLiteral(match, input.query, input.context, budget);
  } else {
    const groups = splitByPreference(pages, (page) => page.evidenceId, preferred);
    const results = await Promise.all(
      groups.map((group) =>
        options.webPages.search(input.query, {
          limit: input.limit,
          ...(options.filterIds || groups.length > 1
            ? { evidenceIds: group.map((page) => page.evidenceId) }
            : {}),
          ...(options.hosts ? { hosts: options.hosts } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      ),
    );
    const hits = alternate(results.map((result) => result.hits));
    wordsOnly = results.every((result) => result.matches === "words");
    const visible = new Set(pages.map((page) => page.evidenceId));
    const texts = new Map(
      await Promise.all(
        [...new Set(hits.map((hit) => hit.evidenceId))]
          .filter((id) => visible.has(id))
          .map(async (id) => [id, await read(id)] as const),
      ),
    );
    matches = hits.flatMap((hit) => {
      const page = texts.get(hit.evidenceId);
      return page && page.text.startsWith(hit.text, hit.offset) ? [{ page, ...hit }] : [];
    });
    narrow = (match) => narrowKeyword(match, budget);
  }

  const counts = new Map<string, number>();
  for (const { page } of matches) {
    counts.set(page.evidenceId, (counts.get(page.evidenceId) ?? 0) + 1);
  }
  const { kept, shortened } = keepWithinBudget(matches.slice(0, input.limit), budget, narrow);
  return { kept, counts, wordsOnly, truncated: shortened || kept.length < matches.length };
}

/** Splits items into those of the preferred pages and the rest, leaving out an empty part. */
function splitByPreference<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  preferred?: ReadonlySet<string>,
): (readonly T[])[] {
  if (!preferred) return [items];
  const chosen = items.filter((item) => preferred.has(idOf(item)));
  const others = items.filter((item) => !preferred.has(idOf(item)));
  return chosen.length && others.length ? [chosen, others] : [items];
}

/** Merges ranked lists by taking one item of each in turn. */
function alternate<T>(lists: readonly (readonly T[])[]): T[] {
  const length = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length }, (_, rank) =>
    lists.flatMap((list) => list.slice(rank, rank + 1)),
  ).flat();
}

function literalMatch(page: StoredText, { offset, length, score }: PageMatch): FindMatch {
  return { page, offset, score, text: page.text.slice(offset, offset + length) };
}

function narrowLiteral(
  match: FindMatch,
  query: string,
  context: number,
  budget: number,
): FindMatch {
  let candidate = match;
  while (matchSize(candidate) > budget && context > MIN_FIND_CONTEXT) {
    context = Math.max(MIN_FIND_CONTEXT, Math.floor(context / 2));
    const hits = findInText(match.page.text, query, "literal", context);
    const hit =
      hits.find(
        (entry) =>
          entry.offset < match.offset + match.text.length &&
          match.offset < entry.offset + entry.length,
      ) ?? hits[0];
    if (!hit) break;
    candidate = literalMatch(match.page, hit);
  }
  return candidate;
}

function narrowKeyword(match: FindMatch, budget: number): FindMatch {
  let low = 0;
  let high = Math.min(match.text.length, budget);
  while (low < high) {
    const end = Math.ceil((low + high) / 2);
    if (matchSize({ ...match, text: match.text.slice(0, end) }) <= budget) low = end;
    else high = end - 1;
  }
  return { ...match, text: match.text.slice(0, low) };
}

function keepWithinBudget(
  ranked: readonly FindMatch[],
  budget: number,
  narrow: (match: FindMatch) => FindMatch,
): { kept: FindMatch[]; shortened: boolean } {
  const kept: FindMatch[] = [];
  let used = 0;
  let shortened = false;
  for (const match of ranked) {
    const candidate = kept.length === 0 && matchSize(match) > budget ? narrow(match) : match;
    const size = matchSize(candidate);
    if (!candidate.text || used + size > budget) break;
    kept.push(candidate);
    shortened ||= candidate !== match;
    used += size;
  }
  return { kept, shortened };
}

export function matchSize(match: FindMatch): number {
  return (
    JSON.stringify(match.text).length +
    JSON.stringify(match.page.url.slice(0, MAX_LISTED_URL_CHARS)).length +
    MATCH_OVERHEAD_CHARS
  );
}
