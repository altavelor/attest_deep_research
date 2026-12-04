import type { WebSourceSelectionDiagnostics } from "@core/diagnosticsWeb";
import { capRedactedText } from "./observationModel";

export const MAX_WEB_SOURCE_TALLIES = 16;
export const MAX_TALLY_SOURCE_ID_CHARS = 80;
export const MAX_TALLY_REASON_CHARS = 120;

export interface WebSourceTally {
  sourceId: string;
  queried: number;
  empty: number;
  failed: number;
  skipped: number;
  results: number;
  lastFailure?: string;
}

export function addWebSourceSelection(
  tallies: readonly WebSourceTally[],
  selection: WebSourceSelectionDiagnostics,
): WebSourceTally[] {
  const bySource = new Map(
    tallies.slice(0, MAX_WEB_SOURCE_TALLIES).map((tally) => [tally.sourceId, { ...tally }]),
  );
  for (const source of selection.sources) {
    const failed = source.outcome === "failed" || source.outcome === "deadline-exceeded";
    const skipped = source.outcome === "health-skipped";
    const queried = source.outcome === "queried";
    if (!queried && !failed && !skipped) continue;
    const sourceId = source.sourceId.slice(0, MAX_TALLY_SOURCE_ID_CHARS);
    if (!sourceId) continue;

    let tally = bySource.get(sourceId);
    if (!tally) {
      if (bySource.size >= MAX_WEB_SOURCE_TALLIES) continue;
      tally = { sourceId, queried: 0, empty: 0, failed: 0, skipped: 0, results: 0 };
      bySource.set(sourceId, tally);
    }
    if (queried) {
      const returned = source.returnedResults ?? 0;
      const results = Number.isSafeInteger(returned) && returned >= 0 ? returned : 0;
      tally.queried += 1;
      tally.results = Math.min(tally.results + results, Number.MAX_SAFE_INTEGER);
      if (results === 0) tally.empty += 1;
    }
    if (failed) tally.failed += 1;
    if (skipped) tally.skipped += 1;
    if ((failed || skipped) && source.reason) {
      tally.lastFailure = capRedactedText(source.reason, MAX_TALLY_REASON_CHARS).text;
    }
  }
  return [...bySource.values()];
}
