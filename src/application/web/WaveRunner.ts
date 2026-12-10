import type { WebSourceDiagnostic } from "@core/diagnostics";
import { scheduleTimeout } from "@shared";
import type {
  SearchProviderResult,
  WebRequestMeter,
  WebSearchOptions,
  WebSearchSource,
} from "@application/ports";
import { webSearchCacheKey } from "@core/web";
import type { WebSearchCache } from "./WebSearchCache";
import { WEB_CACHE_FRESH_TTL_MS, WEB_CACHE_TTL_MS } from "./WebSearchCache";
import type { WebSourceHealthTracker } from "./WebSourceHealthTracker";

export interface PlannedSource {
  source: WebSearchSource;
  diagnostic: WebSourceDiagnostic;
}

export interface WaveRunnerDeps {
  health: WebSourceHealthTracker;
  cache?: WebSearchCache;
  now(): number;
  onSourceError?(sourceId: string, error: unknown): void;
}

export class WaveRunner {
  constructor(private readonly deps: WaveRunnerDeps) {}

  /**
   * Queries the planned sources with bounded concurrency until the deadline
   * passes; latecomers are abandoned rather than awaited. Result lists keep the
   * planned order, so the merge does not depend on who answered first.
   */
  async collectWithDeadline(
    planned: readonly PlannedSource[],
    query: string,
    searchOptions: WebSearchOptions,
    deadlineMs: number,
    signal: AbortSignal | undefined,
    maxConcurrent: number,
    meter: WebRequestMeter,
  ): Promise<{
    lists: SearchProviderResult[][];
    deadlineExceeded: boolean;
    cancelled: boolean;
  }> {
    const lists: SearchProviderResult[][] = planned.map(() => []);
    const controller = new AbortController();
    let cancelledByCaller = signal?.aborted === true;
    const abortOuter = (): void => {
      cancelledByCaller = true;
      controller.abort();
    };
    if (cancelledByCaller) {
      controller.abort();
    } else {
      signal?.addEventListener("abort", abortOuter, { once: true });
    }

    let expired = deadlineMs <= 0;
    if (expired) {
      controller.abort();
    }
    let releaseDeadline: () => void = () => {};
    const deadlineReached = new Promise<void>((resolve) => {
      releaseDeadline = resolve;
    });
    const timer = scheduleTimeout(
      () => {
        expired = true;
        controller.abort();
        releaseDeadline();
      },
      Math.max(0, deadlineMs),
    );

    const cache = searchOptions.mode === "instant" ? undefined : this.deps.cache;
    let next = 0;
    const startedAt = this.deps.now();

    const worker = async (): Promise<void> => {
      while (!expired && !controller.signal.aborted) {
        const index = next++;
        if (index >= planned.length) {
          return;
        }
        const entry = planned[index];
        const sourceId = entry.source.descriptor.id;
        const slot = cache && {
          cache,
          key: webSearchCacheKey({
            sourceId,
            query,
            limit: searchOptions.limit ?? 0,
            recency: searchOptions.recency,
            language: searchOptions.language,
            fingerprint: entry.source.cacheFingerprint?.(),
          }),
        };
        const cached = slot?.cache.get(slot.key);
        if (cached) {
          lists[index] = cached.map((result) => ({ ...result, query }));
          entry.diagnostic.outcome = "cached";
          entry.diagnostic.returnedResults = cached.length;
          entry.diagnostic.promptResults = 0;
          entry.diagnostic.durationMs = 0;
          meter.recordRequest(sourceId, "cached");
          continue;
        }
        const sourceStartedAt = this.deps.now();
        entry.diagnostic.started = true;
        try {
          const results = await entry.source.search(query, {
            ...searchOptions,
            signal: controller.signal,
          });
          if (expired) {
            return;
          }
          lists[index] = results;
          if (slot && results.length > 0) {
            slot.cache.put(
              slot.key,
              results,
              searchOptions.recency ? WEB_CACHE_FRESH_TTL_MS : WEB_CACHE_TTL_MS,
            );
          }
          entry.diagnostic.outcome = "queried";
          entry.diagnostic.returnedResults = results.length;
          entry.diagnostic.promptResults = 0;
          entry.diagnostic.durationMs = this.deps.now() - sourceStartedAt;
          meter.recordRequest(entry.source.descriptor.id, "queried");
          this.deps.health.reportSuccess(entry.source.descriptor.id);
        } catch (error) {
          this.deps.health.reportFailure(entry.source.descriptor.id, error);
          if (expired || controller.signal.aborted) {
            return;
          }
          entry.diagnostic.outcome = "failed";
          entry.diagnostic.reason = sourceErrorReason(error);
          entry.diagnostic.durationMs = this.deps.now() - sourceStartedAt;
          meter.recordRequest(entry.source.descriptor.id, "failed");
          this.deps.onSourceError?.(entry.source.descriptor.id, error);
        }
      }
    };

    const workerCount = Math.max(1, Math.min(maxConcurrent, planned.length));
    const workers = Array.from({ length: workerCount }, () => worker());

    try {
      await Promise.race([Promise.all(workers), deadlineReached]);
    } finally {
      timer.cancel();
      releaseDeadline();
      signal?.removeEventListener("abort", abortOuter);
      controller.abort();
    }

    const cancelled = cancelledByCaller && !expired;
    const elapsed = this.deps.now() - startedAt;
    let deadlineExceeded = false;
    for (const entry of planned) {
      if (entry.diagnostic.outcome !== "deadline-exceeded") {
        continue;
      }
      entry.diagnostic.durationMs = elapsed;
      if (entry.diagnostic.started === true) {
        meter.recordRequest(entry.source.descriptor.id, "failed");
      }
      if (cancelled) {
        entry.diagnostic.outcome = "cancelled";
      } else {
        deadlineExceeded = true;
      }
    }

    return { lists, deadlineExceeded, cancelled };
  }
}

function sourceErrorReason(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "search-failed";
}
