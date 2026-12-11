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

export interface SourceRequest extends PlannedSource {
  query: string;
  options: WebSearchOptions;
}

export interface CollectLimits {
  deadlineMs: number;
  signal?: AbortSignal;
  maxConcurrent: number;
  meter: WebRequestMeter;
}

export interface WaveSearch extends CollectLimits {
  planned: readonly PlannedSource[];
  query: string;
  options: WebSearchOptions;
  cascade?: CascadeRule;
}

export interface WaveAnswer {
  deadlineExceeded: boolean;
  cancelled: boolean;
  enough: boolean;
}

export interface WaveSearchOutcome {
  lists: SearchProviderResult[][];
  deadlineExceeded: boolean;
  cancelled: boolean;
  wavesRun: number;
}

const NOT_NEEDED_REASON = "enough results from earlier sources";
const NARROWED_REASON = "web use of this task is high, so later sources were skipped";

type WaveWalkLimits = Pick<CollectLimits, "deadlineMs" | "signal"> & { maxWaves?: number };

export interface WaveRunnerDeps {
  health: WebSourceHealthTracker;
  cache?: WebSearchCache;
  now(): number;
  onSourceError?(sourceId: string, error: unknown): void;
}

export class WaveRunner {
  constructor(private readonly deps: WaveRunnerDeps) {}

  /**
   * Asks the planned sources wave by wave until the cascade has enough results; without a cascade
   * all sources form one wave. The result lists keep the planned order.
   */
  async runWaves(search: WaveSearch): Promise<WaveSearchOutcome> {
    const { planned, query, options, cascade } = search;
    const waves = cascade ? splitIntoWaves(planned, cascade.sizes) : [planned];
    const lists: SearchProviderResult[][] = planned.map(() => []);

    const run = await this.walkWaves(
      waves,
      { ...search, maxWaves: cascade?.maxWaves },
      async (wave, deadlineMs) => {
        const collected = await this.collectWithDeadline(
          wave.map((entry) => ({ ...entry, query, options })),
          { ...search, deadlineMs },
        );
        wave.forEach((entry, index) => {
          lists[planned.indexOf(entry)] = collected.lists[index];
        });
        return { ...collected, enough: cascade?.isEnough(lists) === true };
      },
    );

    return { lists, ...run };
  }

  /**
   * Walks the waves inside one shared deadline until an answer says it is enough or `maxWaves` waves
   * were asked. While later allowed waves remain, a wave gets only `CASCADE_WAVE_TIME_SHARE` of the
   * time left, so a hung source cannot starve them. A source left unasked is marked as not needed,
   * cancelled or out of time.
   */
  async walkWaves(
    waves: readonly (readonly PlannedSource[])[],
    { deadlineMs, signal, maxWaves }: WaveWalkLimits,
    ask: (wave: readonly PlannedSource[], deadlineMs: number) => Promise<WaveAnswer>,
  ): Promise<Omit<WaveSearchOutcome, "lists">> {
    waves.forEach((wave, index) => {
      for (const entry of wave) entry.diagnostic.wave = index + 1;
    });

    const startedAt = this.deps.now();
    const elapsed = (): number => this.deps.now() - startedAt;
    let deadlineExceeded = false;
    let cancelled = false;
    let enough = false;
    let reached = 0;
    const allowed = Math.min(waves.length, maxWaves ?? waves.length);

    for (const wave of waves.slice(0, allowed)) {
      const remainingMs = Math.max(0, deadlineMs - elapsed());
      if (reached > 0 && (enough || remainingMs === 0 || signal?.aborted)) {
        break;
      }
      const laterWavesRemain = reached < allowed - 1;
      const answer = await ask(
        wave,
        laterWavesRemain ? remainingMs * CASCADE_WAVE_TIME_SHARE : remainingMs,
      );
      deadlineExceeded ||= answer.deadlineExceeded && !laterWavesRemain;
      cancelled ||= answer.cancelled;
      enough = answer.enough;
      reached += 1;
    }

    waves.slice(reached).forEach((wave, offset) => {
      const narrowed = reached + offset >= allowed;
      for (const { diagnostic } of wave) {
        if (enough || narrowed) {
          diagnostic.outcome = "not-needed";
          diagnostic.reason = enough ? NOT_NEEDED_REASON : NARROWED_REASON;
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
    });

    const wavesRun = waves.filter((wave) =>
      wave.some(({ diagnostic }) => diagnostic.started === true || diagnostic.outcome === "cached"),
    ).length;
    return { deadlineExceeded, cancelled, wavesRun };
  }

  /**
   * Answers what the cache holds, then sends the other requests until the deadline passes, to at most
   * `maxConcurrent` sources at once and one request at a time per source. Latecomers are abandoned, a
   * source suspended by an earlier request is not asked again, and result lists keep the request order.
   */
  async collectWithDeadline(
    requests: readonly SourceRequest[],
    { deadlineMs, signal, maxConcurrent, meter }: CollectLimits,
  ): Promise<{
    lists: SearchProviderResult[][];
    deadlineExceeded: boolean;
    cancelled: boolean;
  }> {
    const lists: SearchProviderResult[][] = requests.map(() => []);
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

    const slots = requests.map(({ source, query, options }) => {
      const cache = options.mode === "instant" ? undefined : this.deps.cache;
      return cache && openCacheSlot(cache, source, query, options);
    });
    const misses = requests.flatMap(({ source, query, diagnostic }, index) => {
      const cached = controller.signal.aborted ? undefined : slots[index]?.get();
      if (!cached) return [index];
      lists[index] = cached.map((result) => ({ ...result, query }));
      diagnostic.outcome = "cached";
      diagnostic.returnedResults = cached.length;
      diagnostic.promptResults = 0;
      diagnostic.durationMs = 0;
      meter.recordRequest(source.descriptor.id, "cached");
      return [];
    });
    const lanes = groupBySource(requests, misses);
    let next = 0;
    const startedAt = this.deps.now();

    const ask = async (index: number): Promise<void> => {
      const entry = requests[index];
      const { query, options } = entry;
      const sourceId = entry.source.descriptor.id;
      const sourceStartedAt = this.deps.now();
      entry.diagnostic.started = true;
      try {
        const results = await entry.source.search(query, {
          ...options,
          signal: controller.signal,
        });
        if (expired) {
          return;
        }
        lists[index] = results;
        slots[index]?.put(results);
        entry.diagnostic.outcome = "queried";
        entry.diagnostic.returnedResults = results.length;
        entry.diagnostic.promptResults = 0;
        entry.diagnostic.durationMs = this.deps.now() - sourceStartedAt;
        meter.recordRequest(sourceId, "queried");
        this.deps.health.reportSuccess(sourceId);
      } catch (error) {
        this.deps.health.reportFailure(sourceId, error);
        if (expired || controller.signal.aborted) {
          return;
        }
        entry.diagnostic.outcome = "failed";
        entry.diagnostic.reason = sourceErrorReason(error);
        entry.diagnostic.durationMs = this.deps.now() - sourceStartedAt;
        meter.recordRequest(sourceId, "failed");
        this.deps.onSourceError?.(sourceId, error);
      }
    };

    const worker = async (): Promise<void> => {
      for (let lane = lanes[next++]; lane; lane = lanes[next++]) {
        for (const [position, index] of lane.entries()) {
          if (expired || controller.signal.aborted) {
            return;
          }
          const { source, diagnostic } = requests[index];
          const issue = position > 0 ? this.deps.health.getIssue(source.descriptor.id) : undefined;
          if (issue) {
            diagnostic.outcome = "health-skipped";
            diagnostic.reason = issue.reason;
            continue;
          }
          await ask(index);
        }
      }
    };

    const workerCount = Math.max(1, Math.min(maxConcurrent, lanes.length));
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
    for (const entry of requests) {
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

/** Splits the planned sources into the cascade's waves, keeping their planned order inside each. */
export function splitIntoWaves(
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

/** Groups the given request indexes by their source, in the order the sources first appear. */
function groupBySource(requests: readonly SourceRequest[], indexes: readonly number[]): number[][] {
  const lanes = new Map<WebSearchSource, number[]>();
  for (const index of indexes) {
    const { source } = requests[index];
    lanes.set(source, [...(lanes.get(source) ?? []), index]);
  }
  return [...lanes.values()];
}

function sourceErrorReason(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "search-failed";
}
