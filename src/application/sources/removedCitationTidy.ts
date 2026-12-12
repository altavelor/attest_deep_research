const EMPTY_PAIRS: ReadonlySet<string> = new Set(["()", "[]"]);
const SENTENCE_PUNCTUATION = /^(?:[.,;:!?](?![\p{L}\p{N}[])|\))/u;
const BARE_LINE_PREFIX = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6}|\|)[ \t]*)?$/u;

/**
 * Repairs the punctuation a removed citation left behind: a space before punctuation, a doubled or
 * dangling separator and emptied brackets. `removalOffsets` are positions in `text` where a token
 * was taken out, and text away from them stays unchanged.
 */
export function tidyRemovedCitations(text: string, removalOffsets: readonly number[]): string {
  let tidied = text;
  let site = text.length;
  for (const offset of [...removalOffsets].sort((left, right) => right - left)) {
    site = Math.min(offset, site);
    for (let cut = damageAt(tidied, site); cut; cut = damageAt(tidied, site)) {
      tidied = tidied.slice(0, cut[0]) + tidied.slice(cut[1]);
      site = Math.min(site, cut[0]);
    }
  }
  return tidied;
}

/** Returns the range to delete next around a removal site, or nothing when the site reads clean. */
function damageAt(text: string, site: number): readonly [number, number] | undefined {
  let start = site;
  while (start > 0 && isBlank(text[start - 1])) start -= 1;
  let end = site;
  while (isBlank(text[end])) end += 1;
  const before = text[start - 1] ?? "";
  const after = text[end] ?? "";
  const punctuated = SENTENCE_PUNCTUATION.test(text.slice(end, end + 3));

  if (EMPTY_PAIRS.has(before + after)) return [start - 1, end + 1];
  if (/^[,;]$/u.test(before) && (punctuated || after === "]" || after === "|")) {
    return [start - 1, start];
  }
  if (/^[([|]$/u.test(before) && /^[,;]$/u.test(after)) {
    let next = end + 1;
    while (isBlank(text[next])) next += 1;
    return [end, next];
  }
  if (/^[.!?]$/u.test(before) && /^\.(?=\s|\||$)/u.test(text.slice(end, end + 2))) {
    return [start, end + 1];
  }
  if (end === start || !punctuated) return undefined;
  const linePrefix = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  return BARE_LINE_PREFIX.test(linePrefix) ? undefined : [start, end];
}

function isBlank(character: string | undefined): boolean {
  return character === " " || character === "\t";
}
