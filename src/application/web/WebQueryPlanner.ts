import type { WebRequestTotals, WebSourceDiagnostic } from "@core/diagnostics";
import { ScheduledTimeout, scheduleTimeout } from "@shared";
import {
  classifyWebQuery,
  detectQueryLanguage,
  selectWebSources,
  webPressureOf,
  webSearchStage,
  WebQueryIntent,
  WebSearchStage,
  WebSelectionMode,
  WebSourceCandidate,
  WebSourceExclusion,
  WebSourceExclusionReason,
} from "@core/web";
import {
  SearchProvider,
  SearchProviderResult,
  WebBatchOutcome,
  WebBatchQuery,
  WebDocumentFetchResult,
  WebPageFetchOptions,
  WebPageFetchResult,
  WebPageMetadataResult,
  WebSearchOptions,
  WebSourceRegistry,
} from "@application/ports";
import { WebQueryIntentClassifier } from "./WebQueryIntentClassifier";
import { WebSourceHealthTracker } from "./WebSourceHealthTracker";
import { PlannedSource, WaveRunner, WaveSearchOutcome } from "./WaveRunner";
import { cascadeRule } from "./cascadeRule";
import { mergeSearchResults } from "./mergeSearchResults";
import { buildSelectionDiagnostics, countPromptResults } from "./selectionDiagnostics";
import { PreparedSearch, ResolvedIntent, sourceSearchOptions } from "./preparedSearch";
import { runBatch, searchEachFacet } from "./BatchSearch";
import { WebRequestLedger } from "./WebRequestLedger";
import type { WebSearchCache } from "./WebSearchCache";
import { scopeSearchProvider } from "./scopedSearchProvider";

export interface WebQueryPlannerOptions {
  registry: WebSourceRegistry;

  fetchDelegate?: SearchProvider;

  intentClassifier?: WebQueryIntentClassifier;

  onSourceError?(sourceId: string, error: unknown): void;

  health?: WebSourceHealthTracker;

  cache?: WebSearchCache;

  cascade?: false;

  rateLimitCooldownMs?: number;
  now?: () => number;
}

const DEFAULT_DEADLINE_MS = 20_000;
const DEFAULT_PER_SOURCE_LIMIT = 6;
const DEFAULT_MAX_CONCURRENT_SOURCES = 6;

export class WebQueryPlanner implements SearchProvider {
  private readonly health: WebSourceHealthTracker;
  private readonly waves: WaveRunner;
  private readonly ledger = new WebRequestLedger();

  constructor(private readonly options: WebQueryPlannerOptions) {
    this.health =
      options.health ??
      new WebSourceHealthTracker({
        rateLimitCooldownMs: options.rateLimitCooldownMs,
        now: options.now,
      });
    this.waves = new WaveRunner({
      health: this.health,
      cache: options.cache,
      now: () => this.nowMs(),
      onSourceError: (sourceId, error) => options.onSourceError?.(sourceId, error),
    });
  }

  async search(query: string, options: WebSearchOptions = {}): Promise<SearchProviderResult[]> {
    const prepared = await this.prepare([query], options);
    const { planned, meter, stage, perSourceLimit } = prepared;
    const report = (run: Omit<WaveSearchOutcome, "lists">, newResults = 0): void => {
      options.onSourceSelection?.(buildSelectionDiagnostics(prepared, run, { newResults }));
    };

    if (planned.length === 0) {
      report({
        deadlineExceeded: false,
        cancelled: options.signal?.aborted === true,
        wavesRun: 0,
      });
      return [];
    }

    const searchOptions = sourceSearchOptions(query, options, prepared);
    const run = await this.waves.runWaves({
      planned,
      query,
      options: searchOptions,
      deadlineMs: prepared.remainingMs,
      signal: options.signal,
      maxConcurrent: prepared.maxConcurrent,
      meter,
      ...(stage
        ? {
            cascade: cascadeRule(
              stage,
              searchOptions,
              options.limit ?? perSourceLimit,
              prepared.pressure,
            ),
          }
        : {}),
    });

    const { merged, limited } = mergeSearchResults(run.lists, searchOptions, prepared.mergedLimit);
    countPromptResults(planned, run.lists, limited);
    report(run, meter.noteUrls(merged.map((result) => result.source.url)));

    return limited;
  }

  /**
   * Searches the facets of one call in a single stage. A call without a cascade, with one facet or
   * with `mergeFacets: false` runs them as separate searches.
   */
  async searchBatch(
    queries: readonly WebBatchQuery[],
    options: WebSearchOptions = {},
  ): Promise<WebBatchOutcome[]> {
    const stage = this.stageOf(options);
    const staged = stage ? { ...options, stage } : options;
    if (!stage || options.mergeFacets === false || queries.length < 2) {
      return searchEachFacet(this, queries, staged);
    }
    const prepared = await this.prepare(
      queries.map(({ text }) => text),
      staged,
    );
    return runBatch(this.waves, queries, staged, { ...prepared, stage });
  }

  private stageOf(options: WebSearchOptions): WebSearchStage | undefined {
    const cascades = (options.mode ?? "thinking") === "thinking" && this.options.cascade !== false;
    if (!cascades) return undefined;
    return options.stage ?? webSearchStage((options.meter ?? this.ledger).totals());
  }

  /** Counts one search per query, resolves a shared intent and plans the sources before any request. */
  private async prepare(
    queries: readonly string[],
    options: WebSearchOptions,
  ): Promise<PreparedSearch> {
    const text = queries.join(" | ");
    const meter = options.meter ?? this.ledger;
    const mode: WebSelectionMode = options.mode ?? "thinking";
    const stage = this.stageOf(options);
    queries.forEach(() => meter.recordSearch());
    const language = options.language ?? detectQueryLanguage(text);
    const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;

    const startedAt = this.nowMs();
    const intent = await this.resolveIntent(text, mode, options, deadlineMs);
    return {
      mode,
      stage,
      pressure: webPressureOf(meter.totals(), options.budgetSpent === true),
      language,
      intent,
      ...this.planSources({ mode, language }, intent.intent),
      meter,
      deadlineMs,
      remainingMs: Math.max(0, deadlineMs - (this.nowMs() - startedAt)),
      perSourceLimit: options.perSourceLimit ?? options.limit ?? DEFAULT_PER_SOURCE_LIMIT,
      mergedLimit: options.limit ?? Number.POSITIVE_INFINITY,
      maxConcurrent: options.maxConcurrentSources ?? DEFAULT_MAX_CONCURRENT_SOURCES,
    };
  }

  scoped(): SearchProvider {
    return scopeSearchProvider(this, this.ledger);
  }

  requestTotals(): WebRequestTotals {
    return this.ledger.totals();
  }

  searchSourceLabels(query: string, options: WebSearchOptions = {}): readonly string[] {
    const mode: WebSelectionMode = options.mode ?? "thinking";
    const language = options.language ?? detectQueryLanguage(query);
    const intent = options.intent ?? (mode === "instant" ? undefined : classifyWebQuery(query));
    return this.planSources({ mode, language }, intent).planned.map(
      (entry) => entry.source.descriptor.label,
    );
  }

  /**
   * Explicit intent wins; otherwise Thinking asks the classifier and Instant
   * skips classification entirely, since its source pool does not depend on the
   * intent. Classification may spend at most half the web deadline, so the other
   * half is always left for actually querying the sources.
   */
  private async resolveIntent(
    query: string,
    mode: WebSelectionMode,
    options: WebSearchOptions,
    deadlineMs: number,
  ): Promise<ResolvedIntent> {
    if (options.intent) {
      return { intent: options.intent, origin: "explicit" };
    }
    if (mode === "instant") {
      return {};
    }
    const classifier = this.options.intentClassifier;
    if (!classifier) {
      return { intent: classifyWebQuery(query), origin: "heuristic", reason: "no-classifier" };
    }

    const budgetMs = Math.floor(Math.max(0, deadlineMs) / 2);
    if (budgetMs === 0) {
      return { intent: classifyWebQuery(query), origin: "heuristic", reason: "web-deadline" };
    }

    const controller = new AbortController();
    const abortOuter = (): void => controller.abort();
    if (options.signal?.aborted === true) {
      controller.abort();
    } else {
      options.signal?.addEventListener("abort", abortOuter, { once: true });
    }

    let timer: ScheduledTimeout | undefined;
    const expiry = new Promise<ResolvedIntent>((resolve) => {
      timer = scheduleTimeout(() => {
        controller.abort();
        resolve({ intent: classifyWebQuery(query), origin: "heuristic", reason: "web-deadline" });
      }, budgetMs);
    });

    const classified = classifier.classify(query, controller.signal).catch(() => ({
      intent: classifyWebQuery(query),
      origin: "heuristic" as const,
      reason: "classifier-failed",
    }));

    try {
      return await Promise.race([classified, expiry]);
    } finally {
      timer?.cancel();
      options.signal?.removeEventListener("abort", abortOuter);
      controller.abort();
    }
  }

  private planSources(
    context: { mode: WebSelectionMode; language: WebSearchOptions["language"] },
    intent: WebQueryIntent | undefined,
  ): { planned: PlannedSource[]; diagnostics: WebSourceDiagnostic[] } {
    const sources = this.options.registry.enabledSources();
    const byId = new Map(sources.map((source) => [source.descriptor.id, source]));

    const selection = selectWebSources(
      sources.map((source) => ({ descriptor: source.descriptor, activation: source.activation })),
      {
        mode: context.mode,
        ...(intent ? { intent } : {}),
        ...(context.language ? { language: context.language } : {}),
      },
    );

    const diagnostics: WebSourceDiagnostic[] = [];
    const filtered: WebSourceExclusion[] = [];

    for (const exclusion of selection.excluded) {
      if (exclusion.reason === "intent-mismatch") {
        filtered.push(exclusion);
        continue;
      }
      diagnostics.push({
        sourceId: exclusion.sourceId,
        label: byId.get(exclusion.sourceId)?.descriptor.label ?? exclusion.sourceId,
        activation: exclusion.activation,
        outcome: "excluded",
        reason: exclusionReason(exclusion.reason, context.mode, intent),
      });
    }

    const planned: PlannedSource[] = [];
    const admit = (candidates: readonly WebSourceCandidate[]): void => {
      for (const candidate of candidates) {
        const source = byId.get(candidate.descriptor.id);
        if (!source) {
          continue;
        }
        const issue = this.health.getIssue(candidate.descriptor.id);
        if (issue) {
          diagnostics.push({
            sourceId: candidate.descriptor.id,
            label: candidate.descriptor.label,
            activation: candidate.activation,
            outcome: "health-skipped",
            reason: issue.reason,
          });
          continue;
        }
        const diagnostic: WebSourceDiagnostic = {
          sourceId: candidate.descriptor.id,
          label: candidate.descriptor.label,
          activation: candidate.activation,
          outcome: "deadline-exceeded",
          started: false,
          queryOrder: planned.length + 1,
        };
        planned.push({ source, diagnostic });
        diagnostics.push(diagnostic);
      }
    };

    admit(selection.ordered);

    if (planned.length === 0 && filtered.length > 0) {
      admit(
        filtered.flatMap((exclusion) => {
          const source = byId.get(exclusion.sourceId);
          return source
            ? [{ descriptor: source.descriptor, activation: exclusion.activation }]
            : [];
        }),
      );
      return { planned, diagnostics };
    }

    for (const exclusion of filtered) {
      diagnostics.push({
        sourceId: exclusion.sourceId,
        label: byId.get(exclusion.sourceId)?.descriptor.label ?? exclusion.sourceId,
        activation: exclusion.activation,
        outcome: "intent-filtered",
        reason: exclusionReason(exclusion.reason, context.mode, intent),
      });
    }

    return { planned, diagnostics };
  }

  private nowMs(): number {
    return this.options.now?.() ?? Date.now();
  }

  async fetchPage(url: string, options?: WebPageFetchOptions): Promise<WebPageFetchResult> {
    const delegate = this.requireFetchDelegate();
    if (!delegate?.fetchPage) {
      return fetchUnavailable();
    }
    return delegate.fetchPage(url, options);
  }

  async fetchMetadata(url: string, options?: WebPageFetchOptions): Promise<WebPageMetadataResult> {
    const delegate = this.requireFetchDelegate();
    if (!delegate?.fetchMetadata) {
      return fetchUnavailable();
    }
    return delegate.fetchMetadata(url, options);
  }

  async fetchDocument(url: string, options?: WebPageFetchOptions): Promise<WebDocumentFetchResult> {
    const delegate = this.requireFetchDelegate();
    if (!delegate?.fetchDocument) {
      return fetchUnavailable();
    }
    return delegate.fetchDocument(url, options);
  }

  private requireFetchDelegate(): SearchProvider | undefined {
    return this.options.fetchDelegate;
  }
}

function exclusionReason(
  reason: WebSourceExclusionReason,
  mode: WebSelectionMode,
  intent: WebQueryIntent | undefined,
): string {
  if (reason === "instant-specialized") {
    return `specialized source skipped in ${mode} mode`;
  }
  if (reason === "no-search-capability") {
    return "source does not support search";
  }
  if (reason === "intent-mismatch") {
    return `no signal for intent: ${intent ?? "unknown"}`;
  }
  return intent ? `disabled (intent: ${intent})` : "disabled";
}

function fetchUnavailable(): {
  ok: false;
  error: { code: string; message: string; retryable: false };
} {
  return {
    ok: false,
    error: {
      code: "web-fetch-unavailable",
      message: "No page-fetch provider is configured.",
      retryable: false,
    },
  };
}
