import type { PageToolSet } from "@core/agent/tool";

export const MAX_STORED_PAGE_CHARS = 4_000_000;
export const MOBILE_STORED_PAGE_CHARS = 1_000_000;
export const STORED_PAGE_TTL_MS = 86_400_000;
export const PDF_RESPONSE_BYTES = 32 * 1024 * 1024;
export const MOBILE_PDF_RESPONSE_BYTES = 16 * 1024 * 1024;

export const PAGE_INLINE_CHARS = 24_000;
export const MAX_FETCH_TASK_CHARS = 300;
export const PAGE_LOAD_TIMEOUT_MS = 30_000;
export const PAGE_HEAD_CHARS = 1_500;
export const PAGE_EVIDENCE_HEAD_CHARS = 2_000;
export const MAX_PAGE_EVIDENCE_CHARS = 16_000;

export interface PageSetLimits {
  openedPages: number;
  neighbors: number;
  readChars: number;
  searchChars: number;
  evidenceChars: number;
}

export const PAGE_SET_LIMITS: Readonly<Record<PageToolSet, Readonly<PageSetLimits>>> = {
  basic: {
    openedPages: 25,
    neighbors: 2,
    readChars: 4_000,
    searchChars: 4_000,
    evidenceChars: MAX_PAGE_EVIDENCE_CHARS,
  },
  full: {
    openedPages: 40,
    neighbors: 5,
    readChars: 8_000,
    searchChars: 6_000,
    evidenceChars: 32_000,
  },
};
export const MIN_PROVIDER_PAGE_CHARS = 1_000;
export const MAX_PROVIDER_PAGE_CHARS = 12_000;
export const MAX_PROVIDER_TEXT_CHARS = 600_000;
export const PAGE_OUTLINE_ENTRIES = 40;
export const MAX_BATCH_OUTPUT_CHARS = 96_000;
export const MIN_BATCH_OUTPUT_CHARS = 16_000;
export const MAX_FIND_RESULT_CHARS = 4_000;
export const MAX_READ_RANGE_CHARS = 4_000;
export const MIN_READ_RANGE_CHARS = 200;
export const DEFAULT_READ_RANGE_CHARS = 2_000;
export const MAX_FIND_RESULT_IDS = 20;
export const MAX_FIND_LIMIT = 20;
export const DEFAULT_FIND_LIMIT = 8;
export const MIN_FIND_CONTEXT = 80;
export const MAX_FIND_CONTEXT = 1_000;
export const DEFAULT_FIND_CONTEXT = 250;
export const MAX_SEARCH_CALL_CHARS = 20_000;
export const MIN_SEARCH_CALL_CHARS = 4_000;

/** Returns how many characters of hits one search call may return: a quarter of the run's result budget, within fixed limits. */
export function searchCallCharsFor(maxResultChars?: number): number {
  if (maxResultChars === undefined) return MAX_SEARCH_CALL_CHARS;
  return Math.min(
    MAX_SEARCH_CALL_CHARS,
    Math.max(MIN_SEARCH_CALL_CHARS, Math.floor(maxResultChars / 4)),
  );
}

/** Returns how many characters of pages one batch fetch may return: a quarter of the run's result budget, within fixed limits. */
export function batchOutputCharsFor(maxResultChars?: number): number {
  if (maxResultChars === undefined) return MAX_BATCH_OUTPUT_CHARS;
  return Math.min(
    MAX_BATCH_OUTPUT_CHARS,
    Math.max(MIN_BATCH_OUTPUT_CHARS, Math.floor(maxResultChars / 4)),
  );
}
