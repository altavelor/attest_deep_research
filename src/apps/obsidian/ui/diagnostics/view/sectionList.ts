import { attentionItems } from "../report/attention";
import { DiagnosticReportV3 } from "../report/types";
import { SECTION_IDS } from "./sectionIds";
import { attentionNode } from "./sections/attention";
import { deepResearchNode } from "./sections/deepResearch";
import { inputNode } from "./sections/input";
import { internalsNode } from "./sections/internals";
import { runTraceNode } from "./sections/runTrace";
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
  return [
    {
      id: SECTION_IDS.attention,
      label: "Attention",
      node: attentionNode(attention),
      inNav: attention.length > 0,
    },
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
