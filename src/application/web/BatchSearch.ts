import type { WebSourceDiagnostic } from "@core/diagnostics";
import { attributeResults, planFacetUnion, webQueryText, type WebSearchStage } from "@core/web";
import type {
  SearchProvider,
  SearchProviderResult,
  WebBatchOutcome,
  WebBatchQuery,
  WebSearchOptions,
} from "@application/ports";
import { cascadeRule } from "./cascadeRule";
import { mergeSearchResults } from "./mergeSearchResults";
import { sourceSearchOptions, type PreparedSearch } from "./preparedSearch";
import { buildSelectionDiagnostics, countPromptResults } from "./selectionDiagnostics";
import {
  splitIntoWaves,
  type PlannedSource,
  type SourceRequest,
  type WaveRunner,
} from "./WaveRunner";

const MAX_UNION_RESULTS = 25;

interface Facet {
  query: WebBatchQuery;
  options: WebSearchOptions;
  lists: SearchProviderResult[][];
  served: number;
  answered: number;
}

interface FacetRequest extends SourceRequest {
  facets: readonly Facet[];
}

/** Runs every facet as a search of its own, one after another, and tags each trace with its facet. */
export async function searchEachFacet(
  provider: Pick<SearchProvider, "search">,
  queries: readonly WebBatchQuery[],
  options: WebSearchOptions,
): Promise<WebBatchOutcome[]> {
  const outcomes: WebBatchOutcome[] = [];
  for (const { text, structured } of queries) {
    let results: SearchProviderResult[] | undefined;
    if (!options.signal?.aborted) {
      try {
        results = await provider.search(text, {
          ...options,
          structured,
          ...(options.onSourceSelection
            ? {
                onSourceSelection: (selection) =>
                  options.onSourceSelection?.({ ...selection, query: text }),
              }
            : {}),
        });
      } catch {
        results = undefined;
      }
    }
    outcomes.push({ query: text, results: results ?? [], failed: results === undefined });
  }
  return outcomes;
}

/**
 * Answers the facets of one call together, traced as one selection: each wave asks only the facets
 * that still lack results, with one OR request to a source that can union them and one per facet
 * otherwise. A source gets its requests one at a time, so the time budget of one search is multiplied
 * by the most requests any source must send. A facet fails when none of its requests answered.
 */
export async function runBatch(
  waves: WaveRunner,
  queries: readonly WebBatchQuery[],
  options: WebSearchOptions,
  prepared: PreparedSearch & { stage: WebSearchStage },
): Promise<WebBatchOutcome[]> {
  const { planned, stage, meter, perSourceLimit } = prepared;
  const facets: Facet[] = queries.map((query) => ({
    query,
    options: sourceSearchOptions(
      query.text,
      { ...options, structured: query.structured },
      prepared,
    ),
    lists: planned.map(() => []),
    served: 0,
    answered: 0,
  }));
  const target = Math.max(1, options.limit ?? perSourceLimit);
  const short = (): Facet[] =>
    facets.filter((facet) => !cascadeRule(stage, facet.options, target).isEnough(facet.lists));
  const rule = cascadeRule(stage, options, target, prepared.pressure);
  const planWaves = splitIntoWaves(planned, rule.sizes);
  const requestsInTurn = Math.max(
    1,
    ...planWaves
      .slice(0, rule.maxWaves)
      .flat()
      .map((entry) => requestsTo(entry, facets, stage, perSourceLimit).length),
  );
  const limits = {
    deadlineMs: prepared.remainingMs * requestsInTurn,
    signal: options.signal,
    maxConcurrent: prepared.maxConcurrent,
    meter,
  };
  let cached = 0;

  const run = await waves.walkWaves(
    planWaves,
    { ...limits, maxWaves: rule.maxWaves },
    async (wave, deadlineMs) => {
      const pending = short();
      const requests = wave.flatMap((entry) => requestsTo(entry, pending, stage, perSourceLimit));
      const collected = await waves.collectWithDeadline(requests, { ...limits, deadlineMs });
      requests.forEach((request, index) => {
        const sourceIndex = planned.findIndex(({ source }) => source === request.source);
        distribute(request, collected.lists[index], sourceIndex);
      });
      for (const { source, diagnostic } of wave) {
        const served = requests.filter((request) => request.source === source);
        summarizeRequests(
          diagnostic,
          served.map((request) => request.diagnostic),
        );
      }
      cached += requests.filter(({ diagnostic }) => diagnostic.outcome === "cached").length;
      return { ...collected, enough: short().length === 0 };
    },
  );

  const answers = facets.map((facet) => ({
    facet,
    ...mergeSearchResults(facet.lists, facet.options, prepared.mergedLimit),
  }));
  countPromptResults(
    planned,
    planned.map((_, index) => facets.flatMap((facet) => facet.lists[index])),
    answers.flatMap(({ limited }) => limited),
  );
  const newResults = meter.noteUrls(
    answers.flatMap(({ merged }) => merged.map((result) => result.source.url)),
  );
  options.onSourceSelection?.({
    ...buildSelectionDiagnostics(prepared, run, { newResults, cached }),
    query: queries.map(({ text }) => text).join(" | "),
  });

  return answers.map(({ facet, limited }) => ({
    query: facet.query.text,
    results: limited,
    failed: facet.served > 0 && facet.answered === 0,
  }));
}

/** Plans one wave's requests to a source: a union per shared language and recency, singles for the rest. */
function requestsTo(
  entry: PlannedSource,
  pending: readonly Facet[],
  stage: WebSearchStage,
  perSourceLimit: number,
): FacetRequest[] {
  const alike = new Map<string, Facet[]>();
  for (const facet of pending) {
    const key = `${facet.options.language} ${facet.options.recency ?? ""}`;
    alike.set(key, [...(alike.get(key) ?? []), facet]);
  }
  const unions = [...alike.values()].flatMap(
    (group) => unionRequest(entry, group, stage, perSourceLimit) ?? [],
  );
  const unioned = new Set(unions.flatMap(({ facets }) => facets));
  return [
    ...unions,
    ...pending
      .filter((facet) => !unioned.has(facet))
      .map((facet) => facetRequest(entry, [facet], facet.query.text, facet.options)),
  ];
}

/**
 * Builds the OR request for as many of the facets as the source can carry whole. While its compiled
 * query would drop an alternative, the last member leaves the union and is asked on its own.
 */
function unionRequest(
  entry: PlannedSource,
  group: readonly Facet[],
  stage: WebSearchStage,
  perSourceLimit: number,
): FacetRequest | undefined {
  let candidates = group;
  for (;;) {
    const { union, members } = planFacetUnion(
      candidates.map(({ query }) => query),
      entry.source.descriptor.queryCapabilities,
      stage,
    );
    if (!union) return undefined;
    const facets = members.map((index) => candidates[index]);
    const limit = Math.min(perSourceLimit * facets.length, MAX_UNION_RESULTS);
    const options = { ...facets[0].options, structured: union, limit, perSourceLimit: limit };
    if (entry.source.keepsEveryAlternative?.(options)) {
      const text = webQueryText({ ...union, any: [...union.any].sort() });
      return facetRequest(entry, facets, text, options);
    }
    candidates = facets.slice(0, -1);
  }
}

function facetRequest(
  { source, diagnostic }: PlannedSource,
  facets: readonly Facet[],
  query: string,
  options: WebSearchOptions,
): FacetRequest {
  return { source, diagnostic: { ...diagnostic }, facets, query, options };
}

/** Hands a request's results to the facets it served, splitting a union's results by their wording. */
function distribute(
  { facets, diagnostic }: FacetRequest,
  results: readonly SearchProviderResult[],
  sourceIndex: number,
): void {
  const owners = attributeResults(
    results.map(({ source }) => ({
      title: source.title ?? "",
      snippet: source.snippet ?? "",
      url: source.url,
    })),
    facets.map(({ query }) => query),
  );
  results.forEach((result, index) => {
    const facet = facets[owners[index]];
    facet.lists[sourceIndex].push({ ...result, query: facet.query.text });
  });
  const answered = diagnostic.outcome === "queried" || diagnostic.outcome === "cached";
  for (const facet of facets) {
    facet.served += 1;
    if (answered) facet.answered += 1;
  }
}

/**
 * Folds the requests one source served into its single row. Any answer makes the row `queried`, or
 * `cached` when no request went out for it; counts and durations are summed.
 */
function summarizeRequests(
  row: WebSourceDiagnostic,
  requests: readonly WebSourceDiagnostic[],
): void {
  const first = (outcome: WebSourceDiagnostic["outcome"]) =>
    requests.find((request) => request.outcome === outcome);
  const total = (read: (request: WebSourceDiagnostic) => number | undefined): number =>
    requests.reduce((sum, request) => sum + (read(request) ?? 0), 0);
  const reason = requests.find((request) => request.reason !== undefined)?.reason;
  row.outcome = (first("queried") ?? first("cached") ?? first("failed") ?? requests[0]).outcome;
  row.started = requests.some((request) => request.started === true);
  row.requests = requests.filter((request) => request.started === true).length;
  row.durationMs = total((request) => (request.started === true ? request.durationMs : 0));
  if (requests.some((request) => request.returnedResults !== undefined)) {
    row.returnedResults = total((request) => request.returnedResults);
    row.promptResults = 0;
  }
  if (reason !== undefined) row.reason = reason;
}
