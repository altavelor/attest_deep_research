import { DiagnosticReportV3, Finding } from "../../report/types";
import { BadgeVariant, badge, card, classToken, code } from "../primitives";
import { SECTION_IDS } from "../sectionIds";
import { ReportNode, el } from "../tree";

/** Draws the findings card, or null when the run produced no findings. */
export function findingsNode(findings: DiagnosticReportV3["findings"]): ReportNode | null {
  if (findings.findings.length === 0) return null;
  return card(
    "Findings",
    [el("p", "dr-findings-summary", findings.summary), ...findings.findings.map(findingNode)],
    { id: SECTION_IDS.findings },
  );
}

function findingNode(finding: Finding): ReportNode {
  const variant: BadgeVariant =
    finding.severity === "error"
      ? "danger"
      : finding.severity === "warning"
        ? "warning"
        : "neutral";
  const evidence = Object.entries(finding.evidence).map(([key, value]) =>
    code(`${key}: ${JSON.stringify(value) ?? ""}`),
  );
  return el(
    "div",
    `dr-finding dr-finding-${classToken(finding.severity)}`,
    el(
      "div",
      "dr-finding-header",
      el("strong", undefined, finding.title),
      badge(finding.affectedSection, variant),
    ),
    el("p", "dr-finding-detail", finding.detail),
    evidence.length > 0 && el("p", "dr-finding-evidence", ...evidence),
  );
}
