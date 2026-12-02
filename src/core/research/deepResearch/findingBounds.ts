import { MAX_BRANCH_FINDING_BYTES, MAX_BRANCH_FINDING_CHARS } from "./limits";
import { escapePromptText } from "./promptText";

export const FINDINGS_TOTAL_CHARS = 120_000;
export const MIN_FINDING_SHARE_CHARS = 12_000;

/** Returns how many characters of each finding a request over `count` findings carries. */
export function findingCharShare(count: number): number {
  const even = Math.floor(FINDINGS_TOTAL_CHARS / count);
  return Math.min(MAX_BRANCH_FINDING_CHARS, Math.max(MIN_FINDING_SHARE_CHARS, even));
}

/**
 * Cuts a finding to a limit without leaving half a surrogate pair or half a citation token at the
 * cut, and counts the omitted characters.
 */
export function findingExcerpt(text: string, limit: number): { text: string; omitted: number } {
  if (text.length <= limit) return { text, omitted: 0 };
  const kept = text
    .slice(0, limit)
    .replace(/[\ud800-\udbff]$/, "")
    .replace(/\[[^\]\n]{0,200}$/, "");
  return { text: kept, omitted: text.length - kept.length };
}

/** Returns the escaped excerpt of a finding for a prompt, ending a cut one with what it omits. */
export function findingPromptText(text: string, limit: number): string {
  const excerpt = findingExcerpt(text, limit);
  const shown = escapePromptText(excerpt.text);
  return excerpt.omitted > 0 ? `${shown}\n[cut: ${excerpt.omitted} characters omitted]` : shown;
}

/** Returns the UTF-8 size of a text as it is stored: its JSON string encoding. */
export function encodedFindingBytes(text: string): number {
  return new TextEncoder().encode(JSON.stringify(text)).length;
}

/** Tells whether a stored finding text is within both its character and its encoded-size bound. */
export function isFindingText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_BRANCH_FINDING_CHARS &&
    encodedFindingBytes(value) <= MAX_BRANCH_FINDING_BYTES
  );
}

/**
 * Cuts a finding to its character bound and then to the longest prefix whose stored encoding fits
 * the byte bound, without splitting a surrogate pair.
 */
export function boundFindingText(text: string): string {
  let bounded = text.slice(0, MAX_BRANCH_FINDING_CHARS);
  if (encodedFindingBytes(bounded) <= MAX_BRANCH_FINDING_BYTES) return bounded;
  let low = 0;
  let high = bounded.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (encodedFindingBytes(bounded.slice(0, middle)) <= MAX_BRANCH_FINDING_BYTES) low = middle;
    else high = middle - 1;
  }
  bounded = bounded.slice(0, low);
  const last = bounded.charCodeAt(bounded.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? bounded.slice(0, -1) : bounded;
}
