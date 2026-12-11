import type { WebRequestTotals, WebSourceRequestCount } from "@core/diagnostics";
import { normalizeUrlForDedupe } from "@core/web";
import type { WebRequestMeter } from "@application/ports";

export const MAX_TRACKED_WEB_URLS = 2_000;

/**
 * In-memory counter of provider requests for one scope. Every record is also
 * forwarded to the parent meter, so a child scope rolls up into its parent.
 */
export class WebRequestLedger implements WebRequestMeter {
  private searches = 0;
  private requests = 0;
  private failed = 0;
  private cached = 0;
  private uniqueUrls = 0;
  private readonly seenUrls = new Set<string>();
  private readonly bySource = new Map<string, WebSourceRequestCount>();

  constructor(private readonly parent?: WebRequestMeter) {}

  recordSearch(): void {
    this.searches += 1;
    this.parent?.recordSearch();
  }

  recordRequest(sourceId: string, outcome: "queried" | "failed" | "cached"): void {
    const count = this.sourceCount(sourceId);
    if (outcome === "cached") {
      this.cached += 1;
      count.cached += 1;
    } else {
      this.requests += 1;
      count.requests += 1;
      if (outcome === "failed") {
        this.failed += 1;
        count.failed += 1;
      }
    }
    this.parent?.recordRequest(sourceId, outcome);
  }

  noteUrls(urls: readonly string[]): number {
    let fresh = 0;
    for (const url of urls) {
      const key = normalizeUrlForDedupe(url);
      if (this.seenUrls.has(key)) continue;
      fresh += 1;
      if (this.seenUrls.size < MAX_TRACKED_WEB_URLS) this.seenUrls.add(key);
    }
    this.uniqueUrls += fresh;
    this.parent?.noteUrls(urls);
    return fresh;
  }

  totals(): WebRequestTotals {
    return {
      searches: this.searches,
      requests: this.requests,
      failed: this.failed,
      cached: this.cached,
      uniqueUrls: this.uniqueUrls,
      bySource: Object.fromEntries(
        [...this.bySource].map(([sourceId, count]) => [sourceId, { ...count }]),
      ),
    };
  }

  private sourceCount(sourceId: string): WebSourceRequestCount {
    let count = this.bySource.get(sourceId);
    if (!count) {
      count = { requests: 0, failed: 0, cached: 0 };
      this.bySource.set(sourceId, count);
    }
    return count;
  }
}
