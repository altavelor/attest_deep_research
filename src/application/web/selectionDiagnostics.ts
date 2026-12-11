import type { WebSourceSelectionDiagnostics } from "@core/diagnostics";
import type { SearchProviderResult } from "@application/ports";
import type { PreparedSearch } from "./preparedSearch";
import type { PlannedSource, WaveSearchOutcome } from "./WaveRunner";

/** Records on each source that answered how many of its results made it into the returned list. */
export function countPromptResults(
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

/**
 * Assembles the diagnostics of one search from its plan and its waves. A row that served several
 * requests counts each of them, and `cached` overrides the number of rows answered from the cache.
 */
export function buildSelectionDiagnostics(
  search: PreparedSearch,
  run: Omit<WaveSearchOutcome, "lists">,
  counts: { newResults: number; cached?: number },
): WebSourceSelectionDiagnostics {
  const { mode, stage, language, intent, diagnostics, mergedLimit } = search;
  return {
    mode,
    deadlineMs: search.deadlineMs,
    perSourceLimit: search.perSourceLimit,
    ...(Number.isFinite(mergedLimit) ? { mergedLimit } : {}),
    deadlineExceeded: run.deadlineExceeded,
    cancelled: run.cancelled,
    ...(stage ? { stage } : {}),
    waves: run.wavesRun,
    language,
    ...(intent.intent ? { intent: intent.intent } : {}),
    ...(intent.origin ? { intentOrigin: intent.origin } : {}),
    ...(intent.reason ? { intentReason: intent.reason } : {}),
    requests: diagnostics.reduce(
      (sum, entry) => sum + (entry.requests ?? (entry.started === true ? 1 : 0)),
      0,
    ),
    cached: counts.cached ?? diagnostics.filter((entry) => entry.outcome === "cached").length,
    newResults: counts.newResults,
    sources: diagnostics,
  };
}
