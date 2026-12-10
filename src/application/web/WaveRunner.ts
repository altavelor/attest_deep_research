import type { WebSourceDiagnostic } from "@core/diagnostics";
import { CASCADE_WAVE_TIME_SHARE, planWebWaves, type WebSourceCandidate } from "@core/web";
import { scheduleTimeout } from "@shared";
import type {
  SearchProviderResult,
  WebRequestMeter,
  WebSearchOptions,
  WebSearchSource,
} from "@application/ports";
import type { WebSearchCache } from "./WebSearchCache";
import { openCacheSlot } from "./cacheSlot";
import type { CascadeRule } from "./cascadeRule";
import type { WebSourceHealthTracker } from "./WebSourceHealthTracker";

export interface PlannedSource {
  source: WebSearchSource;
  diagnostic: WebSourceDiagnostic;
}

export interface WaveSearch {
  planned: readonly PlannedSource[];
  query: string;
  options: WebSearchOptions;
  deadlineMs: number;
  signal?: AbortSignal;
  maxConcurrent: number;
  meter: WebRequestMeter;
  cascade?: CascadeRule;
}

export interface WaveSearchOutcome {
  lists: SearchProviderResult[][];
  deadlineExceeded: boolean;
  cancelled: boolean;
  wavesRun: number;
}

const NOT_NEEDED_REASON = "enough results from earlier sources";

export interface WaveRunnerDeps {
  health: WebSourceHealthTracker;
  cache?: WebSearchCache;
  now(): number;
  onSourceError?(sourceId: string, error: unknown): void;
}

export class WaveRunner {
  constructor(private readonly deps: WaveRunnerDeps) {}

  /**
   * Asks the planned sources wave by wave inside one shared deadline, until the cascade has enough
   * results; without a cascade all sources form one wave. While later waves remain, a wave gets only
   * `CASCADE_WAVE_TIME_SHARE` of the time left, so a hung source cannot starve them. A source left
   * unasked is marked as not needed, cancelled or out of time, and the result lists keep the planned
   * order.
   */
  async runWaves(search: WaveSearch): Promise<WaveSearchOutcome> {
    const { planned, signal, cascade } = search;
    const waves = cascade ? splitIntoWaves(planned, cascade.sizes) : [planned];
    waves.forEach((wave, index) => {
      for (const entry of wave) entry.diagnostic.wave = index + 1;
    });

    const lists: SearchProviderResult[][] = planned.map(() => []);
    const startedAt = this.deps.now();
    const elapsed = (): number => this.deps.now() - startedAt;
    let deadlineExceeded = false;
    let cancelled = false;
    let enough = false;
    let reached = 0;

    for (const wave of waves) {
      const remainingMs = Math.max(0, search.deadlineMs - elapsed());
      if (reached > 0 && (enough || remainingMs === 0 || signal?.aborted)) {
        break;
      }
      const laterWavesRemain = reached < waves.length - 1;
      const collected = await this.collectWithDeadline(
        wave,
        search.query,
        search.options,
        laterWavesRemain ? remainingMs * CASCADE_WAVE_TIME_SHARE : remainingMs,
        signal,
        search.maxConcurrent,
        search.meter,
      );
      wave.forEach((entry, index) => {
        lists[planned.indexOf(entry)] = collected.lists[index];
      });
      deadlineExceeded ||= collected.deadlineExceeded && !laterWavesRemain;
      cancelled ||= collected.cancelled;
      enough = cascade?.isEnough(lists) === true;
      reached += 1;
    }

    for (const { diagnostic } of waves.slice(reached).flat()) {
      if (enough) {
        diagnostic.outcome = "not-needed";
        diagnostic.reason = NOT_NEEDED_REASON;
        continue;
      }
      diagnostic.durationMs = elapsed();
      if (signal?.aborted) {
        diagnostic.outcome = "cancelled";
        cancelled = true;
      } else {
        deadlineExceeded = true;
      }
    }

    const wavesRun = waves.filter((wave) =>
      wave.some(({ diagnostic }) => diagnostic.started === true || diagnostic.outcome === "cached"),
    ).length;
    return { lists, deadlineExceeded, cancelled, wavesRun };
  }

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
        const slot = cache && openCacheSlot(cache, entry.source, query, searchOptions);
        const cached = slot?.get();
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
          slot?.put(results);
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

function splitIntoWaves(
  planned: readonly PlannedSource[],
  sizes: CascadeRule["sizes"],
): PlannedSource[][] {
  const entries = new Map<WebSourceCandidate, PlannedSource>(
    planned.map((entry) => [
      { descriptor: entry.source.descriptor, activation: entry.diagnostic.activation },
      entry,
    ]),
  );
  return planWebWaves([...entries.keys()], sizes).map((wave) =>
    wave.map((candidate) => entries.get(candidate)!),
  );
}

function sourceErrorReason(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "search-failed";
}
