import type { SearchProviderResult } from "@application/ports";

export const WEB_CACHE_MAX_ENTRIES = 300;
export const WEB_CACHE_MAX_CHARS = 4_000_000;
export const WEB_CACHE_TTL_MS = 1_800_000;
export const WEB_CACHE_FRESH_TTL_MS = 300_000;

export interface WebSearchCacheOptions {
  now?: () => number;
  maxEntries?: number;
  maxChars?: number;
}

interface CacheEntry {
  results: SearchProviderResult[];
  expiresAt: number;
  chars: number;
}

/**
 * Keeps the per-source result lists of recent searches in memory, evicting the least recently
 * used entries by count and by an estimate of their characters. Reads and writes exchange
 * copies, so a caller cannot change what the cache hands out next.
 */
export class WebSearchCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly maxChars: number;
  private totalChars = 0;

  constructor(options: WebSearchCacheOptions = {}) {
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? WEB_CACHE_MAX_ENTRIES;
    this.maxChars = options.maxChars ?? WEB_CACHE_MAX_CHARS;
  }

  get(key: string): SearchProviderResult[] | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (this.now() >= entry.expiresAt) {
      this.remove(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return structuredClone(entry.results);
  }

  put(key: string, results: readonly SearchProviderResult[], ttlMs: number): void {
    this.remove(key);
    const chars = results.reduce((sum, result) => sum + estimateChars(result), 0);
    if (chars > this.maxChars) {
      return;
    }
    this.entries.set(key, {
      results: structuredClone([...results]),
      expiresAt: this.now() + ttlMs,
      chars,
    });
    this.totalChars += chars;
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries && this.totalChars <= this.maxChars) {
        break;
      }
      this.remove(oldest);
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry) {
      this.totalChars -= entry.chars;
      this.entries.delete(key);
    }
  }
}

function estimateChars(result: SearchProviderResult): number {
  const { title, snippet, url } = result.source;
  return title.length + snippet.length + url.length + (result.extractedText?.length ?? 0);
}
