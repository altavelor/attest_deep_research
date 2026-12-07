import { DiagnosticReportV3 } from "../../../report/types";
import { runSettingsRows } from "../../chat/settingLabels";
import { dl, notRecorded, sub } from "../../primitives";
import { ReportNode } from "../../tree";

const TITLE = "Settings of this run";

/** Draws the settings a run started with, leaving out the thinking level for other modes and the research fields outside Deep Research. */
export function settingsNodes(report: DiagnosticReportV3): ReportNode[] {
  const { settings } = report;
  if (!settings) return [notRecorded(TITLE)];
  return [sub(TITLE), dl(runSettingsRows(settings))];
}
