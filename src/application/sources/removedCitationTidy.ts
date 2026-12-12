const EMPTY_PAIRS: ReadonlySet<string> = new Set(["()", "[]", "（）"]);
const LINK_OR_TAG_LEAD = /^[\]!<]$/u;
const SENTENCE_PUNCTUATION = /^(?:[.,;:!?](?![\p{L}\p{N}[])|[)，。；：！？）])/u;
const SEPARATOR = /^[,;，；、]$/u;
const OPENING = /^[([|（]$/u;
const SEPARATOR_GAP = /^[ \t,;，；、]*$/u;
const BARE_LINE_PREFIX = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6}|\|)[ \t]*)?$/u;

const MAX_REPAIRED_REMOVALS = 500;
const MAX_GAP_CHARS = 4;
const MAX_CUTS_PER_SITE = 4;
const REACH = 64;

interface RemovalSite {
  start: number;
  end: number;
}

/**
 * Repairs the punctuation removed citations left behind: a space before punctuation, a doubled or
 * dangling separator and emptied brackets. `removalOffsets` are positions in `text` where a token
 * was taken out; text away from them stays unchanged, as does all of it past a fixed removal count.
 */
export function tidyRemovedCitations(text: string, removalOffsets: readonly number[]): string {
  if (removalOffsets.length > MAX_REPAIRED_REMOVALS) return text;
  const sites = removalSites(text, removalOffsets);
  const done: string[] = [];
  let tail = "";
  let copied = 0;
  sites.forEach(({ start, end }, index) => {
    tail += text.slice(copied, start);
    if (tail.length > REACH) {
      done.push(tail.slice(0, -REACH));
      tail = tail.slice(-REACH);
    }
    copied = Math.min(sites[index + 1]?.start ?? text.length, end + REACH);
    tail = repairedAt(tail + text.slice(end, copied), tail.length);
  });
  return done.join("") + tail + text.slice(copied);
}

/** Joins removals that only separators stand between, so those separators leave with them. */
function removalSites(text: string, offsets: readonly number[]): RemovalSite[] {
  const sites: RemovalSite[] = [];
  for (const offset of [...offsets].sort((left, right) => left - right)) {
    const last = sites.at(-1);
    if (
      last &&
      offset - last.end <= MAX_GAP_CHARS &&
      SEPARATOR_GAP.test(text.slice(last.end, offset))
    ) {
      last.end = offset;
    } else {
      sites.push({ start: offset, end: offset });
    }
  }
  return sites;
}

function repairedAt(window: string, site: number): string {
  let repaired = window;
  let position = site;
  for (let cuts = 0; cuts < MAX_CUTS_PER_SITE; cuts += 1) {
    const cut = damageAt(repaired, position);
    if (!cut) break;
    repaired = repaired.slice(0, cut[0]) + repaired.slice(cut[1]);
    position = Math.min(position, cut[0]);
  }
  return repaired;
}

/** Returns the range to delete next around a removal site, or nothing when the site reads clean. */
function damageAt(text: string, site: number): readonly [number, number] | undefined {
  const start = blankRunStart(text, site);
  const end = blankRunEnd(text, site);
  const before = text[start - 1] ?? "";
  const after = text[end] ?? "";
  const punctuated = SENTENCE_PUNCTUATION.test(text.slice(end, end + 3));

  if (EMPTY_PAIRS.has(before + after) && !LINK_OR_TAG_LEAD.test(text[start - 2] ?? "")) {
    return [start - 1, end + 1];
  }
  if (SEPARATOR.test(before) && (punctuated || after === "]" || after === "|")) {
    const earlier = text[blankRunStart(text, start - 1) - 1] ?? "";
    if (!SEPARATOR.test(earlier)) return [start - 1, start];
  }
  if (OPENING.test(before) && SEPARATOR.test(after)) {
    const next = blankRunEnd(text, end + 1);
    if (!SEPARATOR.test(text[next] ?? "")) return [end, next];
  }
  if (/^[.!?]$/u.test(before) && /^\.(?=\s|\||$)/u.test(text.slice(end, end + 2))) {
    return [start, end + 1];
  }
  if (end === start || !punctuated) return undefined;
  const linePrefix = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  return BARE_LINE_PREFIX.test(linePrefix) ? undefined : [start, end];
}

function blankRunStart(text: string, index: number): number {
  let start = index;
  while (start > 0 && isBlank(text[start - 1])) start -= 1;
  return start;
}

function blankRunEnd(text: string, index: number): number {
  let end = index;
  while (isBlank(text[end])) end += 1;
  return end;
}

function isBlank(character: string | undefined): boolean {
  return character === " " || character === "\t";
}
