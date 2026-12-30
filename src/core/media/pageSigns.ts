export const PAGE_SIGN_REASONS = ["garbled-text", "text-gap", "large-image"] as const;

export type PageSignReason = (typeof PAGE_SIGN_REASONS)[number];

export interface PageFacts {
  page: number;
  chars: number;
  replacementRatio: number;
  largestImage?: { width: number; height: number };
}

export const PAGE_SIGN_LIMITS = {
  garbledRatio: 0.1,
  gapShare: 0.2,
  medianFloor: 200,
  largeImageEdge: 400,
} as const;

export const MAX_INSPECTED_PAGES = 5000;

export const MAX_LISTED_PAGES = 8;

export const MAX_PAGE_HANDLES_PER_RUN = 24;

function isUnreadable(codePoint: number): boolean {
  return (
    codePoint === 0xfffd ||
    (codePoint >= 0xe000 && codePoint <= 0xf8ff) ||
    (codePoint >= 0xf0000 && codePoint <= 0xffffd) ||
    (codePoint >= 0x100000 && codePoint <= 0x10fffd)
  );
}

/** Returns the share of non-blank characters that are U+FFFD or private-use, 0 for a blank text. */
export function replacementRatio(text: string): number {
  let visible = 0;
  let unreadable = 0;
  for (const char of text) {
    if (/\s/u.test(char)) continue;
    visible += 1;
    if (isUnreadable(char.codePointAt(0)!)) unreadable += 1;
  }
  return visible === 0 ? 0 : unreadable / visible;
}

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Marks the pages of a document that are probably not readable as text: garbled text, a page
 * with far less text than its neighbours or none, and a page holding a large embedded image.
 * Only the first `MAX_INSPECTED_PAGES` facts are read.
 */
export function flagPages(
  facts: readonly PageFacts[],
): Array<{ page: number; reasons: PageSignReason[] }> {
  const inspected = facts.slice(0, MAX_INSPECTED_PAGES);
  const withText = inspected.filter((fact) => fact.chars > 0).map((fact) => fact.chars);
  const median = withText.length > 0 ? medianOf(withText) : 0;
  const gapBelow = median >= PAGE_SIGN_LIMITS.medianFloor ? median * PAGE_SIGN_LIMITS.gapShare : 0;
  const flagged: Array<{ page: number; reasons: PageSignReason[] }> = [];
  for (const fact of inspected) {
    const reasons: PageSignReason[] = [];
    if (fact.replacementRatio > PAGE_SIGN_LIMITS.garbledRatio) reasons.push("garbled-text");
    if (fact.chars === 0 || fact.chars < gapBelow) reasons.push("text-gap");
    const image = fact.largestImage;
    if (
      image &&
      image.width >= PAGE_SIGN_LIMITS.largeImageEdge &&
      image.height >= PAGE_SIGN_LIMITS.largeImageEdge
    ) {
      reasons.push("large-image");
    }
    if (reasons.length > 0) flagged.push({ page: fact.page, reasons });
  }
  return flagged;
}
