import type { SubAgentRunTrace } from "@core/diagnostics";
import { MAX_TRACE_TOOL_COUNTS } from "@core/diagnosticsTrace";
import {
  capRedactedText,
  MAX_TALLY_REASON_CHARS,
  MAX_TALLY_SOURCE_ID_CHARS,
  MAX_WEB_SOURCE_TALLIES,
  type NormalizedUsage,
  type WebSourceTally,
} from "@core/research";
import { boundDiagnosticId } from "@core/research/deepResearch";

type Redact = (text: string) => string;

/** Returns the bounded usage of a run, keeping only reported finite nonnegative counts. */
export function runUsage(usage: NormalizedUsage, redact: Redact): SubAgentRunTrace["usage"] {
  return {
    ...optionalCount("inputTokens", usage.inputTokens),
    ...optionalCount("outputTokens", usage.outputTokens),
    ...optionalCount("reasoningTokens", usage.reasoningTokens),
    ...optionalCount("cachedInputTokens", usage.cachedInputTokens),
    requestCount: count(usage.requestCount),
    modelRounds: count(usage.modelRounds),
    toolCalls: count(usage.toolCalls),
    ...optionalCount("searchCalls", usage.searchCalls),
    ...(usage.toolCounts ? { toolCounts: toolCounts(usage.toolCounts) } : {}),
    ...(usage.webSources ? { webSources: sourceTallies(usage.webSources, redact) } : {}),
    durationMs: count(usage.durationMs),
  };
}

function sourceTallies(tallies: readonly WebSourceTally[], redact: Redact): WebSourceTally[] {
  return tallies.slice(0, MAX_WEB_SOURCE_TALLIES).map((tally) => ({
    sourceId: tally.sourceId.slice(0, MAX_TALLY_SOURCE_ID_CHARS),
    queried: count(tally.queried),
    empty: count(tally.empty),
    failed: count(tally.failed),
    skipped: count(tally.skipped),
    results: count(tally.results),
    ...text("lastFailure", tally.lastFailure, redact, MAX_TALLY_REASON_CHARS),
  }));
}

function toolCounts(counts: Readonly<Record<string, number>>): Record<string, number> {
  const bounded: Record<string, number> = {};
  for (const [name, value] of Object.entries(counts)) {
    if (!isCount(value)) continue;
    if (Object.keys(bounded).length >= MAX_TRACE_TOOL_COUNTS) break;
    bounded[boundDiagnosticId(name)] = value;
  }
  return bounded;
}

/** Returns the redacted string value cut to the limit under the key, or nothing for a non-string. */
export function text<Key extends string>(
  key: Key,
  value: unknown,
  redact: Redact,
  limit: number,
): { [K in Key]?: string } {
  if (typeof value !== "string") return {};
  return { [key]: capRedactedText(redact(value), limit).text } as { [K in Key]?: string };
}

/** Returns the value under the key when it is a finite nonnegative count, otherwise nothing. */
export function optionalCount<Key extends string>(
  key: Key,
  value: unknown,
): { [K in Key]?: number } {
  return isCount(value) ? ({ [key]: value } as { [K in Key]?: number }) : {};
}

function count(value: unknown): number {
  return isCount(value) ? value : 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
