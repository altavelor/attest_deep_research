import { DiagnosticReportV3 } from "../../../report/types";
import { dl, notRecorded, sub } from "../../primitives";
import { ReportNode } from "../../tree";

const TITLE = "Settings of this run";

/** Draws the settings a run started with, leaving out the thinking level for other modes and the research fields outside Deep Research. */
export function settingsNodes(report: DiagnosticReportV3): ReportNode[] {
  const { settings } = report;
  if (!settings) return [notRecorded(TITLE)];
  const rows: Array<[string, string | undefined]> = [
    ["Run mode", settings.runMode],
    ["Model", settings.chatModelProfileId],
    ["Index", settings.indexProfileId],
    ["Search mode", settings.searchMode],
    ["Context mode", settings.contextMode],
    ["Research mode", settings.researchMode],
  ];
  if (settings.runMode === "thinking") rows.push(["Thinking level", settings.thinkingLevel]);
  if (settings.runMode === "deep-research") {
    rows.push(
      ["Research depth", settings.researchDepth],
      ["Depth binding", settings.researchDepthBinding],
      ["Plan mode", settings.researchPlanMode],
    );
  }
  return [sub(TITLE), dl(rows.filter((row): row is [string, string] => row[1] !== undefined))];
}
