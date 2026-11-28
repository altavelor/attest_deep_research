import { DiagnosticReportV3 } from "../report/types";
import { SECTION_IDS } from "./sectionIds";
import { deepResearchNode } from "./sections/deepResearch";
import { findingsNode } from "./sections/findings";
import { inputNode } from "./sections/input";
import { internalsNode } from "./sections/internals";
import { runTraceNode } from "./sections/runTrace";
import { ReportNode } from "./tree";

export interface ReportSection {
  id: string;
  label: string;
  node: ReportNode | null;
}

/** Builds every body section once so the navigation and the page agree on which sections are drawn. */
export function reportSections(report: DiagnosticReportV3): ReportSection[] {
  return [
    { id: SECTION_IDS.findings, label: "Findings", node: findingsNode(report.findings) },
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
