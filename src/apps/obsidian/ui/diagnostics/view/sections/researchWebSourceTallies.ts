import { createTranslator, type Translate } from "@adapters/i18n";
import type { SubAgentRunTrace, SubAgentSessionTrace } from "@core/diagnostics";
import { DEFAULT_LOCALE } from "@core/i18n";
import type { WebSourceTally } from "@core/research";
import { dataTable, panel } from "../primitives";
import type { ReportNode } from "../tree";

const english = createTranslator(DEFAULT_LOCALE).t;

export function researchWebSourceTalliesNodes(
  sessions: readonly SubAgentSessionTrace[],
  t: Translate = english,
): ReportNode[] {
  const tallies = sumTallies(sessions);
  if (tallies.length === 0) return [];
  return [
    panel(t("chat.deepResearch.diagnostic.webSources.title"), [
      dataTable(
        [
          t("chat.deepResearch.diagnostic.webSources.source"),
          t("chat.deepResearch.diagnostic.webSources.queried"),
          t("chat.deepResearch.diagnostic.webSources.empty"),
          t("chat.deepResearch.diagnostic.webSources.failed"),
          t("chat.deepResearch.diagnostic.webSources.skipped"),
          t("chat.deepResearch.diagnostic.webSources.results"),
          t("chat.deepResearch.diagnostic.webSources.requests"),
          t("chat.deepResearch.diagnostic.webSources.lastFailure"),
        ],
        tallies.map(({ sourceId, queried, empty, failed, skipped, results, lastFailure }) => [
          sourceId,
          queried,
          empty,
          failed,
          skipped,
          results,
          queried + failed,
          lastFailure ?? "—",
        ]),
        "dr-research-web-sources",
      ),
    ]),
  ];
}

function sumTallies(sessions: readonly SubAgentSessionTrace[]): WebSourceTally[] {
  const runs = sessions.flatMap(({ runs }) => runs);
  runs.sort((left, right) => runTime(left) - runTime(right));
  const bySource = new Map<string, WebSourceTally>();
  for (const run of runs) {
    for (const tally of run.usage.webSources ?? []) {
      let sum = bySource.get(tally.sourceId);
      if (!sum) {
        sum = { sourceId: tally.sourceId, queried: 0, empty: 0, failed: 0, skipped: 0, results: 0 };
        bySource.set(tally.sourceId, sum);
      }
      sum.queried += tally.queried;
      sum.empty += tally.empty;
      sum.failed += tally.failed;
      sum.skipped += tally.skipped;
      sum.results += tally.results;
      if (run.completedAt && tally.lastFailure !== undefined) sum.lastFailure = tally.lastFailure;
    }
  }
  return [...bySource.values()].sort((left, right) => left.sourceId.localeCompare(right.sourceId));
}

function runTime(run: SubAgentRunTrace): number {
  return Date.parse(run.completedAt ?? "") || 0;
}
