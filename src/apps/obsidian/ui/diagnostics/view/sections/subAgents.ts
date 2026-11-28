import { formatDuration } from "../../report/format";
import { ThinkingLoopSection } from "../../report/types";
import { dl, sub } from "../primitives";
import { ReportNode } from "../tree";

/**
 * Draws the run-level sub-agent summary, keeping sub-agents launched through
 * map_sources in their own block. Absent telemetry yields no nodes at all.
 */
export function subAgentNodes(loop: ThinkingLoopSection | null): ReportNode[] {
  if (!loop) return [];
  const nodes: ReportNode[] = [];
  if (loop.subAgents) {
    const summary = loop.subAgents;
    nodes.push(
      sub("Sub-agents"),
      dl([
        ["Runs", String(summary.count)],
        [
          "Total / slowest duration",
          `${formatDuration(summary.totalDurationMs)} / ${formatDuration(summary.maxDurationMs)}`,
        ],
        [
          "Round-limit hits / synthesis fallbacks",
          `${summary.roundLimitHits} / ${summary.synthesisFallbacks}`,
        ],
        [
          "Search calls inside / at top level",
          `${summary.searchCalls} / ${summary.topLevelSearchCalls}`,
        ],
        ["Sources imported / dropped", `${summary.importedSources} / ${summary.droppedSources}`],
      ]),
    );
  }
  if (loop.mapSources) {
    const summary = loop.mapSources;
    nodes.push(
      sub("Sub-agents (map_sources)"),
      dl([
        ["Runs", String(summary.count)],
        [
          "Total / slowest duration",
          `${formatDuration(summary.totalDurationMs)} / ${formatDuration(summary.maxDurationMs)}`,
        ],
        [
          "Round-limit hits / synthesis fallbacks",
          `${summary.roundLimitHits} / ${summary.synthesisFallbacks}`,
        ],
        ["Search calls", String(summary.searchCalls)],
      ]),
    );
  }
  return nodes;
}
