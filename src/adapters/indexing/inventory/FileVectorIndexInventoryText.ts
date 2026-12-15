import { FindInIndexMatch, FindInIndexOptions } from "@application/ports";
import type { StoredChunk } from "../store/FileVectorIndexState";

export interface MatchableChunk {
  row: Pick<StoredChunk["row"], "id" | "chunkIndex" | "text" | "source">;
}

export type IndexTextMatcher =
  | RegExp
  | {
      kind: "literal";
      pattern: string;
      caseSensitive: boolean;
    };

export function createIndexMatcher(options: FindInIndexOptions): IndexTextMatcher | null {
  if (options.mode === "literal") {
    return {
      kind: "literal",
      pattern: options.caseSensitive ? options.pattern : options.pattern.toLocaleLowerCase(),
      caseSensitive: options.caseSensitive === true,
    };
  }
  try {
    return new RegExp(options.pattern, options.caseSensitive ? "g" : "gi");
  } catch {
    return null;
  }
}

/**
 * Tells whether a regular expression repeats a group that itself repeats or chooses between
 * alternatives, which lets a failed match backtrack for time that grows exponentially with the
 * text. Escapes and character classes are skipped, and a bounded `?` or `{n}` repeat is not counted.
 */
export function backtracksWithoutBound(pattern: string): boolean {
  const groups: { repeats: boolean; chooses: boolean }[] = [];
  const repeatsAt = (index: number): boolean =>
    pattern[index] === "+" ||
    pattern[index] === "*" ||
    (pattern[index] === "{" && /^\{\d+,\d*\}/.test(pattern.slice(index)));
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      index += 1;
    } else if (inClass) {
      inClass = char !== "]";
    } else if (char === "[") {
      inClass = true;
    } else if (char === "(") {
      groups.push({ repeats: false, chooses: false });
    } else if (char === "|" && groups.length > 0) {
      groups.at(-1)!.chooses = true;
    } else if (char === ")") {
      const group = groups.pop();
      const repeated = repeatsAt(index + 1);
      if (group && repeated && (group.repeats || group.chooses)) return true;
      if (group && (repeated || group.repeats) && groups.length > 0) groups.at(-1)!.repeats = true;
    } else if (repeatsAt(index) && groups.length > 0) {
      groups.at(-1)!.repeats = true;
    }
  }
  return false;
}

export function matchesInChunk(
  chunk: MatchableChunk,
  sourcePath: string,
  matcher: IndexTextMatcher,
  limit = Number.POSITIVE_INFINITY,
): FindInIndexMatch[] {
  if (!(matcher instanceof RegExp)) {
    const text = matcher.caseSensitive ? chunk.row.text : chunk.row.text.toLocaleLowerCase();
    const matches: FindInIndexMatch[] = [];
    let start = text.indexOf(matcher.pattern);
    while (start !== -1) {
      const end = start + matcher.pattern.length;
      matches.push(toFindMatch(chunk, sourcePath, start, end, matches.length));
      if (matches.length >= limit) break;
      start = text.indexOf(matcher.pattern, Math.max(end, start + 1));
    }
    return matches;
  }

  const matches: FindInIndexMatch[] = [];
  matcher.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(chunk.row.text)) !== null) {
    const value = match[0];
    if (value.length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    matches.push(
      toFindMatch(chunk, sourcePath, match.index, match.index + value.length, matches.length),
    );
    if (matches.length >= limit) break;
  }
  return matches;
}

export function frequentTerms(texts: string[]): Array<{ term: string; count: number }> {
  const stop = new Set([
    "the",
    "and",
    "for",
    "with",
    "that",
    "this",
    "from",
    "are",
    "was",
    "were",
    "или",
    "для",
    "что",
    "как",
    "это",
  ]);
  const counts = new Map<string, number>();
  for (const text of texts) {
    for (const term of text.toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []) {
      if (!stop.has(term)) {
        counts.set(term, (counts.get(term) ?? 0) + 1);
      }
    }
  }
  return Array.from(counts.entries())
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 20)
    .map(([term, count]) => ({ term, count }));
}

function toFindMatch(
  chunk: MatchableChunk,
  sourcePath: string,
  start: number,
  end: number,
  index: number,
): FindInIndexMatch {
  const contextStart = Math.max(0, start - 120);
  const contextEnd = Math.min(chunk.row.text.length, end + 120);
  return {
    id: `${chunk.row.id}:match:${index}`,
    chunkId: chunk.row.id,
    sourcePath,
    chunkIndex: chunk.row.chunkIndex ?? 0,
    start,
    end,
    match: chunk.row.text.slice(start, end),
    context: chunk.row.text.slice(contextStart, contextEnd).replace(/\s+/g, " ").trim(),
    source: chunk.row.source,
  };
}
