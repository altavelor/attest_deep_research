import { MAX_BRANCH_FINDING_BYTES, MAX_BRANCH_FINDING_CHARS } from "./limits";
import { escapePromptText } from "./promptText";
import type { BranchFinding } from "./types";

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

/**
 * Returns the escaped excerpt of a finding for a prompt. One that storage or the excerpt cut ends
 * with the number of characters both omitted.
 */
export function findingPromptText(
  { text, omittedChars = 0 }: Pick<BranchFinding, "text" | "omittedChars">,
  limit: number,
): string {
  const excerpt = findingExcerpt(text, limit);
  const shown = escapePromptText(excerpt.text);
  const omitted = omittedChars + excerpt.omitted;
  return omitted > 0 ? `${shown}\n[cut: ${omitted} characters omitted]` : shown;
}

/** Returns the field that records the characters storage bounds removed, empty when none were. */
export function omittedCharsField(
  recorded: number | undefined,
  removed: number,
): Pick<BranchFinding, "omittedChars"> {
  const omittedChars = (recorded ?? 0) + removed;
  return omittedChars > 0 ? { omittedChars } : {};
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

/** Returns a finding with a narrowed source list, keeping its cited-unread tokens within that list. */
export function withCitationTokens(
  finding: BranchFinding,
  citationTokens: readonly string[],
): BranchFinding {
  const { unreadCitedTokens } = finding;
  if (!unreadCitedTokens) return { ...finding, citationTokens };
  const kept = new Set(citationTokens);
  return {
    ...finding,
    citationTokens,
    unreadCitedTokens: unreadCitedTokens.filter((token) => kept.has(token)),
  };
}

/**
 * Cuts a finding to its character bound and then to the longest prefix whose stored encoding fits
 * the byte bound, without splitting a surrogate pair, and records how many characters it removed.
 */
export function boundFindingText(text: string): Pick<BranchFinding, "text" | "omittedChars"> {
  const bounded = storablePrefix(text);
  return { text: bounded, ...omittedCharsField(undefined, text.length - bounded.length) };
}

function storablePrefix(text: string): string {
  const bounded = text.slice(0, MAX_BRANCH_FINDING_CHARS);
  if (encodedFindingBytes(bounded) <= MAX_BRANCH_FINDING_BYTES) return bounded;
  let low = 0;
  let high = bounded.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (encodedFindingBytes(bounded.slice(0, middle)) <= MAX_BRANCH_FINDING_BYTES) low = middle;
    else high = middle - 1;
  }
  const prefix = bounded.slice(0, low);
  const last = prefix.charCodeAt(prefix.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? prefix.slice(0, -1) : prefix;
}
