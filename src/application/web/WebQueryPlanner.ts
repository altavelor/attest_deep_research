import type {
  WebRequestTotals,
  WebSourceDiagnostic,
  WebSourceSelectionDiagnostics,
} from "@core/diagnostics";
import { ScheduledTimeout, scheduleTimeout } from "@shared";
import {
  classifyWebQuery,
  detectQueryLanguage,
  inferQueryRecency,
  mergeRankedResults,
  selectWebSources,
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
  WebDocumentFetchResult,
  WebPageFetchOptions,
  WebPageFetchResult,
  WebPageMetadataResult,
  WebSearchOptions,
  WebSourceRegistry,
} from "@application/ports";
import { WebQueryIntentClassifier, WebQueryIntentOrigin } from "./WebQueryIntentClassifier";
import { WebSourceHealthTracker } from "./WebSourceHealthTracker";
import { PlannedSource, WaveRunner, WaveSearchOutcome } from "./WaveRunner";
import { cascadeRule } from "./cascadeRule";
import { WebRequestLedger } from "./WebRequestLedger";
import type { WebSearchCache } from "./WebSearchCache";
import { scopeSearchProvider } from "./scopedSearchProvider";
import { validatePublicWebUrl } from "@application/sources";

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

interface ResolvedIntent {
  intent?: WebQueryIntent;
  origin?: WebQueryIntentOrigin;
  reason?: string;
}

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
    const meter = options.meter ?? this.ledger;
    const mode: WebSelectionMode = options.mode ?? "thinking";
    const stage =
      mode === "thinking" && this.options.cascade !== false
        ? (options.stage ?? webSearchStage(meter.totals()))
        : undefined;
    meter.recordSearch();
    const language = options.language ?? detectQueryLanguage(query);
    const recency = options.recency ?? inferQueryRecency(query);
    const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    const perSourceLimit = options.perSourceLimit ?? options.limit ?? DEFAULT_PER_SOURCE_LIMIT;
    const mergedLimit = options.limit ?? Number.POSITIVE_INFINITY;

    const startedAt = this.nowMs();
    const intent = await this.resolveIntent(query, mode, options, deadlineMs);
    const plan = this.planSources({ mode, language }, intent.intent);
    const remainingMs = Math.max(0, deadlineMs - (this.nowMs() - startedAt));

    const report = (run: Omit<WaveSearchOutcome, "lists">, newResults = 0): void => {
      options.onSourceSelection?.(
        buildSelectionDiagnostics({
          mode,
          deadlineMs,
          perSourceLimit,
          mergedLimit,
          deadlineExceeded: run.deadlineExceeded,
          cancelled: run.cancelled,
          stage,
          waves: run.wavesRun,
          language,
          intent,
          diagnostics: plan.diagnostics,
          newResults,
        }),
      );
    };

    if (plan.planned.length === 0) {
      report({
        deadlineExceeded: false,
        cancelled: options.signal?.aborted === true,
        wavesRun: 0,
      });
      return [];
    }

    const searchOptions: WebSearchOptions = {
      ...options,
      language,
      limit: perSourceLimit,
      perSourceLimit,
      ...(recency ? { recency } : {}),
      ...(intent.intent ? { intent: intent.intent } : {}),
    };

    const run = await this.waves.runWaves({
      planned: plan.planned,
      query,
      options: searchOptions,
      deadlineMs: remainingMs,
      signal: options.signal,
      maxConcurrent: options.maxConcurrentSources ?? DEFAULT_MAX_CONCURRENT_SOURCES,
      meter,
      ...(stage
        ? { cascade: cascadeRule(stage, searchOptions, options.limit ?? perSourceLimit) }
        : {}),
    });

    const merged = mergeRankedResults(run.lists, (result) => result.source.url, keepLongestText);
    const limited = merged
      .slice(0, mergedLimit)
      .map((result, index) => ({ ...result, rank: index + 1 }));

    countPromptResults(plan.planned, run.lists, limited);
    report(run, meter.noteUrls(merged.map((result) => result.source.url)));

    return limited;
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

function keepLongestText(
  kept: SearchProviderResult,
  duplicate: SearchProviderResult,
): SearchProviderResult {
  const { extractedText } = duplicate;
  const keptLength = typeof kept.extractedText === "string" ? kept.extractedText.length : 0;
  if (typeof extractedText !== "string" || extractedText.length <= keptLength) return kept;
  const keptUrl = validatePublicWebUrl(kept.source.url);
  const duplicateUrl = validatePublicWebUrl(duplicate.source.url);
  if (!keptUrl.ok || !duplicateUrl.ok || keptUrl.url !== duplicateUrl.url) return kept;
  return { ...kept, extractedText, source: { ...kept.source, wasContentFetched: true } };
}

function countPromptResults(
  planned: readonly PlannedSource[],
  lists: readonly SearchProviderResult[][],
  kept: readonly SearchProviderResult[],
): void {
  const keptUrls = new Set(kept.map((result) => result.source.url));
  planned.forEach((entry, index) => {
    if (entry.diagnostic.outcome !== "queried" && entry.diagnostic.outcome !== "cached") {
      return;
    }
    entry.diagnostic.promptResults = lists[index].filter((result) =>
      keptUrls.has(result.source.url),
    ).length;
  });
}

function buildSelectionDiagnostics(input: {
  mode: WebSelectionMode;
  deadlineMs: number;
  perSourceLimit: number;
  mergedLimit: number;
  deadlineExceeded: boolean;
  cancelled: boolean;
  stage: WebSearchStage | undefined;
  waves: number;
  language: string;
  intent: ResolvedIntent;
  diagnostics: WebSourceDiagnostic[];
  newResults: number;
}): WebSourceSelectionDiagnostics {
  return {
    mode: input.mode,
    deadlineMs: input.deadlineMs,
    perSourceLimit: input.perSourceLimit,
    ...(Number.isFinite(input.mergedLimit) ? { mergedLimit: input.mergedLimit } : {}),
    deadlineExceeded: input.deadlineExceeded,
    cancelled: input.cancelled,
    ...(input.stage ? { stage: input.stage } : {}),
    waves: input.waves,
    language: input.language,
    ...(input.intent.intent ? { intent: input.intent.intent } : {}),
    ...(input.intent.origin ? { intentOrigin: input.intent.origin } : {}),
    ...(input.intent.reason ? { intentReason: input.intent.reason } : {}),
    requests: input.diagnostics.filter((entry) => entry.started === true).length,
    cached: input.diagnostics.filter((entry) => entry.outcome === "cached").length,
    newResults: input.newResults,
    sources: input.diagnostics,
  };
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
