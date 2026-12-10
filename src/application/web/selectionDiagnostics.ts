import type { WebSourceDiagnostic, WebSourceSelectionDiagnostics } from "@core/diagnostics";
import type { WebQueryIntent, WebSearchStage, WebSelectionMode } from "@core/web";
import type { SearchProviderResult } from "@application/ports";
import type { WebQueryIntentOrigin } from "./WebQueryIntentClassifier";
import type { PlannedSource } from "./WaveRunner";

export interface ResolvedIntent {
  intent?: WebQueryIntent;
  origin?: WebQueryIntentOrigin;
  reason?: string;
}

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

/** Assembles the diagnostics of one search from its limits, resolved intent and per-source fates. */
export function buildSelectionDiagnostics(input: {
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
