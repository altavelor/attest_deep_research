import type { Translate } from "@adapters/i18n";
import { attentionItems } from "../report/attention";
import { qualityScorecard } from "../report/quality";
import { branchRows, stageRows, timelineRows } from "../report/rows";
import { RunFlow } from "../report/types";
import { branchTableNode, stageTableNode, unmatchedTraces } from "./branches";
import { SECTION_IDS } from "./sectionIds";
import { attentionNode } from "./sections/attention";
import { deepResearchNode } from "./sections/deepResearch";
import { inputNode } from "./sections/input";
import { mcpNode } from "./sections/mcp";
import { internalsNode } from "./sections/internals";
import { runTraceNode } from "./sections/runTrace";
import { qualityNode } from "./quality";
import { missingTimelineNode, timelineNode } from "./timeline";
import { card } from "./primitives";
import { sessionTraceNode } from "./sessionTrace";
import { ReportNode } from "./tree";

export interface ReportSection {
  id: string;
  label: string;
  node: ReportNode | null;
}

/** Builds every body section once so the navigation and the page agree on which sections are drawn. */
export function reportSections(report: RunFlow, t?: Translate): ReportSection[] {
  const attention = attentionItems(report);
  const stages = stageRows(report);
  const branches = branchRows(report);
  const scorecard = qualityScorecard(report);
  const ran = stages.length > 0 || branches.some((row) => row.attempts > 0);
  return [
    {
      id: SECTION_IDS.attention,
      label: "Attention",
      node: attentionNode(attention),
    },
    {
      id: SECTION_IDS.timeline,
      label: "Timeline",
      node: timelineNode(timelineRows(report)) ?? (ran ? missingTimelineNode() : null),
    },
    {
      id: SECTION_IDS.branches,
      label: "Branches",
      node: branchTableNode(branches, report.deepResearch?.omittedWorks, report.subAgents),
    },
    { id: SECTION_IDS.stages, label: "Stages", node: stageTableNode(stages) },
    { id: SECTION_IDS.quality, label: "Quality", node: scorecard && qualityNode(scorecard) },
    {
      id: SECTION_IDS.subAgents,
      label: "Sub-agents",
      node: card(
        "Sub-agent sessions",
        unmatchedTraces(branches, report.subAgents).map(sessionTraceNode),
        { id: SECTION_IDS.subAgents },
      ),
    },
    { id: SECTION_IDS.runTrace, label: "Run trace", node: runTraceNode(report) },
    {
      id: SECTION_IDS.deepResearch,
      label: "Deep Research",
      node: deepResearchNode(report.deepResearch, report.subAgents, t),
    },
    { id: SECTION_IDS.mcp, label: "MCP", node: mcpNode(report.mcp) },
    { id: SECTION_IDS.input, label: "Input", node: inputNode(report) },
    { id: SECTION_IDS.internals, label: "Internals", node: internalsNode(report) },
  ];
}
