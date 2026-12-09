export interface LineDelta {
  added: string[];
  same: number;
  removed: number;
}

const MAX_CACHED_CHARS = 4_000_000;
const cache = new Map<string, Map<string, LineDelta>>();
let cachedChars = 0;

/**
 * Compares two texts as sets of non-blank lines and reports the lines of the new text that the
 * old one lacks, in order and once each, with the counts of the distinct lines kept and dropped.
 * Order is not compared, so a moved line is neither added nor removed; the result of a pair of
 * texts is remembered within a bound of retained characters, so rebuilding a report of the same
 * chat does not compare them again. Both line endings are read as a line break.
 */
export function lineDelta(previous: string, next: string): LineDelta {
  const cached =
    cache.get(previous)?.get(next) ?? remember(previous, next, compare(previous, next));
  return { ...cached, added: [...cached.added] };
}

function remember(previous: string, next: string, delta: LineDelta): LineDelta {
  const size = previous.length + next.length;
  if (cachedChars + size > MAX_CACHED_CHARS) {
    cache.clear();
    cachedChars = 0;
  }
  const row = cache.get(previous) ?? new Map<string, LineDelta>();
  row.set(next, delta);
  cache.set(previous, row);
  cachedChars += size;
  return delta;
}

function compare(previous: string, next: string): LineDelta {
  const before = new Set(contentLines(previous));
  const after = new Set(contentLines(next));
  const added = [...after].filter((line) => !before.has(line));
  return {
    added,
    same: after.size - added.length,
    removed: [...before].filter((line) => !after.has(line)).length,
  };
}

/** Returns the lines of a text that are not blank, in order and with repeats. */
export function contentLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim() !== "");
}
