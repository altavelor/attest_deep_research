import { webSearchCacheKey } from "@core/web";
import type { SearchProviderResult, WebSearchOptions, WebSearchSource } from "@application/ports";
import { WEB_CACHE_FRESH_TTL_MS, WEB_CACHE_TTL_MS, type WebSearchCache } from "./WebSearchCache";

export interface CacheSlot {
  get(): SearchProviderResult[] | undefined;
  put(results: readonly SearchProviderResult[]): void;
}

/**
 * Binds one source request to its cache entry. A cache failure is a miss on read and a skipped
 * store on write, so it can never be reported as a failure of the source.
 */
export function openCacheSlot(
  cache: WebSearchCache,
  source: WebSearchSource,
  query: string,
  options: WebSearchOptions,
): CacheSlot | undefined {
  let key: string;
  try {
    key = webSearchCacheKey({
      sourceId: source.descriptor.id,
      query,
      limit: options.limit ?? 0,
      recency: options.recency,
      language: options.language,
      fingerprint: source.cacheFingerprint?.(),
      structured: options.structured,
    });
  } catch {
    return undefined;
  }
  const ttlMs = options.recency ? WEB_CACHE_FRESH_TTL_MS : WEB_CACHE_TTL_MS;
  return {
    get() {
      try {
        return cache.get(key);
      } catch {
        return undefined;
      }
    },
    put(results) {
      if (results.length === 0) {
        return;
      }
      try {
        cache.put(key, results, ttlMs);
      } catch {
        return;
      }
    },
  };
}
