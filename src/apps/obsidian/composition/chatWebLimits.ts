import { type AttestSettings, WEB_INDEX_BYTES_PER_MB } from "@adapters/settings";
import { MAX_STORED_PAGE_CHARS, MOBILE_STORED_PAGE_CHARS } from "@core/web";

/** Reads the chat index limits at each use, so a changed setting applies without a restart. */
export function chatWebPageLimits(getSettings: () => AttestSettings, isMobile: boolean) {
  return {
    maxPageChars: isMobile ? MOBILE_STORED_PAGE_CHARS : MAX_STORED_PAGE_CHARS,
    get maxBytes(): number {
      return getSettings().webIndex.chatLimitMb * WEB_INDEX_BYTES_PER_MB;
    },
    get totalBytes(): number {
      const { enabled, totalLimitMb } = getSettings().webIndex;
      return enabled ? totalLimitMb * WEB_INDEX_BYTES_PER_MB : Number.POSITIVE_INFINITY;
    },
  };
}
