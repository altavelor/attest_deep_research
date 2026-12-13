export interface PageExtract {
  offset: number;
  text: string;
}

export interface VerbatimPassageLimits {
  maxExtracts: number;
  maxChars: number;
}

export const MAX_PAGE_EXTRACTS = 8;
export const MAX_EXTRACT_CHARS = 600;
export const MIN_EXTRACTS_PER_PAGE = 5;
export const MAX_FETCH_TASK_CHARS = 300;
const MIN_PASSAGE_CHARS = 10;
const MAX_CANDIDATES = 64;

interface FoldedText {
  text: string;
  starts: number[];
}

/** Returns how many extracts each of several pages may hold when they share the extract limit, at least five. */
export function extractsPerPage(pageCount: number): number {
  return Math.max(MIN_EXTRACTS_PER_PAGE, Math.floor(MAX_PAGE_EXTRACTS / Math.max(1, pageCount)));
}

/**
 * Keeps the candidate quotes that occur in the page text once runs of whitespace are ignored and
 * returns them as the page's own wording with their offsets, in reading order. Candidates that are
 * not strings, are too short, are missing from the page or overlap a quote kept before them are
 * dropped, and the number and length of the extracts are bounded by the limits.
 */
export function selectVerbatimPassages(
  text: string,
  candidates: readonly unknown[],
  limits: VerbatimPassageLimits,
): PageExtract[] {
  const folded = foldWhitespace(text);
  const kept: PageExtract[] = [];
  for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
    if (kept.length >= limits.maxExtracts) break;
    if (typeof candidate !== "string") continue;
    const extract = locate(text, folded, candidate, limits.maxChars);
    if (!extract || kept.some((entry) => overlaps(entry, extract))) continue;
    kept.push(extract);
  }
  return kept.sort((a, b) => a.offset - b.offset);
}

function locate(
  text: string,
  folded: FoldedText,
  candidate: string,
  maxChars: number,
): PageExtract | null {
  const wanted = foldWhitespace(candidate).text.trim().slice(0, maxChars).trimEnd();
  if (wanted.length < MIN_PASSAGE_CHARS) return null;
  const at = folded.text.indexOf(wanted);
  if (at < 0) return null;
  let offset = folded.starts[at]!;
  if (isLowSurrogate(text.charCodeAt(offset))) offset -= 1;
  let end = folded.starts[at + wanted.length - 1]! + 1;
  if (end - offset > maxChars) end = offset + maxChars;
  if (isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  const quote = text.slice(offset, end).trimEnd();
  return quote.length === 0 ? null : { offset, text: quote };
}

function foldWhitespace(text: string): FoldedText {
  let folded = "";
  const starts: number[] = [];
  let inSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    if (/\s/u.test(text[index]!)) {
      if (!inSpace) {
        folded += " ";
        starts.push(index);
      }
      inSpace = true;
      continue;
    }
    inSpace = false;
    folded += text[index];
    starts.push(index);
  }
  return { text: folded, starts };
}

function overlaps(a: PageExtract, b: PageExtract): boolean {
  return a.offset < b.offset + b.text.length && b.offset < a.offset + a.text.length;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
