import { DiagnosticReportV3 } from "../../../report/types";
import { card } from "../../primitives";
import { SECTION_IDS } from "../../sectionIds";
import { ReportNode } from "../../tree";
import { contextNodes } from "./context";
import { modelNodes } from "./model";
import { settingsNodes } from "./settings";
import { policyNodes, retrievalNodes, warningNodes, webNodes } from "./request";

/** Draws the input card holding the request policy, retrieval context, web search and model capability groups. */
export function inputNode(report: DiagnosticReportV3): ReportNode | null {
  return card(
    "Input",
    [
      ...settingsNodes(report),
      ...policyNodes(report),
      ...contextNodes(report),
      ...retrievalNodes(report),
      ...webNodes(report),
      ...modelNodes(report),
      ...warningNodes(report),
    ],
    { id: SECTION_IDS.input },
  );
}
