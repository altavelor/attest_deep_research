import type { WebSourceDiagnostic } from "@core/diagnostics";
import {
  detectQueryLanguage,
  inferQueryRecency,
  type WebQueryIntent,
  type WebQueryLanguage,
  type WebSearchStage,
  type WebSelectionMode,
} from "@core/web";
import type { WebRequestMeter, WebSearchOptions } from "@application/ports";
import type { WebQueryIntentOrigin } from "./WebQueryIntentClassifier";
import type { PlannedSource } from "./WaveRunner";

export interface ResolvedIntent {
  intent?: WebQueryIntent;
  origin?: WebQueryIntentOrigin;
  reason?: string;
}

/** What one search call settles before any source is asked. */
export interface PreparedSearch {
  mode: WebSelectionMode;
  stage: WebSearchStage | undefined;
  language: WebQueryLanguage;
  intent: ResolvedIntent;
  planned: PlannedSource[];
  diagnostics: WebSourceDiagnostic[];
  meter: WebRequestMeter;
  deadlineMs: number;
  remainingMs: number;
  perSourceLimit: number;
  mergedLimit: number;
  maxConcurrent: number;
}

/** Builds the options every source gets for one query: its own language and recency, and the call's limits. */
export function sourceSearchOptions(
  query: string,
  options: WebSearchOptions,
  { perSourceLimit, intent }: Pick<PreparedSearch, "perSourceLimit" | "intent">,
): WebSearchOptions {
  const recency = options.recency ?? inferQueryRecency(query);
  return {
    ...options,
    language: options.language ?? detectQueryLanguage(query),
    limit: perSourceLimit,
    perSourceLimit,
    ...(recency ? { recency } : {}),
    ...(intent.intent ? { intent: intent.intent } : {}),
  };
}
