import { attentionItems } from "../report/attention";
import { branchRows, stageRows, timelineRows } from "../report/rows";
import { DiagnosticReportV3 } from "../report/types";
import { branchTableNode, stageTableNode } from "./branches";
import { SECTION_IDS } from "./sectionIds";
import { attentionNode } from "./sections/attention";
import { deepResearchNode } from "./sections/deepResearch";
import { inputNode } from "./sections/input";
import { internalsNode } from "./sections/internals";
import { runTraceNode } from "./sections/runTrace";
import { missingTimelineNode, timelineNode } from "./timeline";
import { ReportNode } from "./tree";

export interface ReportSection {
  id: string;
  label: string;
  node: ReportNode | null;
  inNav?: boolean;
}

/** Builds every body section once so the navigation and the page agree on which sections are drawn. */
export function reportSections(report: DiagnosticReportV3): ReportSection[] {
  const attention = attentionItems(report);
  const stages = stageRows(report);
  const branches = branchRows(report);
  const ran = stages.length > 0 || branches.some((row) => row.attempts > 0);
  return [
    {
      id: SECTION_IDS.attention,
      label: "Attention",
      node: attentionNode(attention),
      inNav: attention.length > 0,
    },
    {
      id: SECTION_IDS.timeline,
      label: "Timeline",
      node: timelineNode(timelineRows(report)) ?? (ran ? missingTimelineNode() : null),
    },
    {
      id: SECTION_IDS.branches,
      label: "Branches",
      node: branchTableNode(branches, report.deepResearch?.omittedWorks),
    },
    { id: SECTION_IDS.stages, label: "Stages", node: stageTableNode(stages) },
    { id: SECTION_IDS.runTrace, label: "Run trace", node: runTraceNode(report) },
    {
      id: SECTION_IDS.deepResearch,
      label: "Deep Research",
      node: deepResearchNode(report.deepResearch),
    },
    { id: SECTION_IDS.input, label: "Input", node: inputNode(report) },
    { id: SECTION_IDS.internals, label: "Internals", node: internalsNode(report) },
  ];
}
