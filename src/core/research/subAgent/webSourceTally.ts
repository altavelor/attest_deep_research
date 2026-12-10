import type { WebSourceSelectionDiagnostics } from "@core/diagnosticsWeb";
import { capRedactedText, safeSubAgentCode } from "./observationModel";

export const MAX_WEB_SOURCE_TALLIES = 16;
export const MAX_TALLY_REASON_CHARS = 120;
export const WEB_SOURCE_TALLY_COUNT_KEYS = [
  "queried",
  "empty",
  "failed",
  "skipped",
  "results",
] as const;

export interface WebSourceTally {
  sourceId: string;
  queried: number;
  empty: number;
  failed: number;
  skipped: number;
  results: number;
  lastFailure?: string;
}

/** Source ids follow the same short token grammar as diagnostic codes. */
export function isWebSourceTallyId(value: unknown): value is string {
  return typeof value === "string" && safeSubAgentCode(value) === value;
}

/** Projects bounded source usage for persistence or trace export, with failure text redacted. */
export function projectWebSourceTallies(
  tallies: readonly WebSourceTally[],
  redact: (text: string) => string,
): WebSourceTally[] {
  if (!Array.isArray(tallies)) return [];
  return tallies.slice(0, MAX_WEB_SOURCE_TALLIES).flatMap((tally: WebSourceTally) => {
    if (!isWebSourceTallyId(tally?.sourceId)) return [];
    const { sourceId, queried, empty, failed, skipped, results, lastFailure } = tally;
    return [
      {
        sourceId,
        queried: tallyCount(queried),
        empty: tallyCount(empty),
        failed: tallyCount(failed),
        skipped: tallyCount(skipped),
        results: tallyCount(results),
        ...(typeof lastFailure === "string"
          ? { lastFailure: capRedactedText(redact(lastFailure), MAX_TALLY_REASON_CHARS).text }
          : {}),
      },
    ];
  });
}

function tallyCount(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function addWebSourceSelection(
  tallies: readonly WebSourceTally[],
  selection: WebSourceSelectionDiagnostics,
): WebSourceTally[] {
  const bySource = new Map(
    tallies
      .slice(0, MAX_WEB_SOURCE_TALLIES)
      .filter(({ sourceId }) => isWebSourceTallyId(sourceId))
      .map((tally) => [tally.sourceId, { ...tally }]),
  );
  for (const source of selection.sources) {
    const failed = source.outcome === "failed" || source.outcome === "deadline-exceeded";
    const skipped = source.outcome === "health-skipped";
    const queried = source.outcome === "queried";
    if (source.started === false && !skipped) continue;
    if (!queried && !failed && !skipped) continue;
    const { sourceId } = source;
    if (!isWebSourceTallyId(sourceId)) continue;

    let tally = bySource.get(sourceId);
    if (!tally) {
      if (bySource.size >= MAX_WEB_SOURCE_TALLIES) continue;
      tally = { sourceId, queried: 0, empty: 0, failed: 0, skipped: 0, results: 0 };
      bySource.set(sourceId, tally);
    }
    if (queried) {
      const results = tallyCount(source.returnedResults ?? 0);
      tally.queried += 1;
      tally.results = Math.min(tally.results + results, Number.MAX_SAFE_INTEGER);
      if (results === 0) tally.empty += 1;
    }
    if (failed) tally.failed += 1;
    if (skipped) tally.skipped += 1;
    if (failed || skipped) {
      tally.lastFailure = capRedactedText(
        source.reason || source.outcome,
        MAX_TALLY_REASON_CHARS,
      ).text;
    }
  }
  return [...bySource.values()];
}
