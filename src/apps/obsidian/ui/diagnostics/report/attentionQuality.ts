import type { DeepResearchQuality } from "@core/diagnostics";
import {
  LOW_READ_PERCENT,
  MIN_ADMITTED_FOR_READ_CHECK,
  SHALLOW_OPENED_MAX,
  SHALLOW_SEARCH_SHARE,
  qualityScorecard,
  unavailableByBranch,
} from "./quality";
import { DiagnosticReportV3 } from "./types";

const QUALITY_ANCHOR = "dr-quality";
const BRANCHES_ANCHOR = "dr-branches";

export type AddAttention = (
  severity: "error" | "warning" | "info",
  code: string,
  title: string,
  detail: string,
  anchor: string,
) => void;

/** Adds the source, citation, verification and output-limit problems that the report's quality figures show. */
export function qualityItems(report: DiagnosticReportV3, add: AddAttention): void {
  const scorecard = qualityScorecard(report);
  if (!scorecard) return;
  const { integrity, total, verification, efficiency } = scorecard;
  if (integrity.unavailableCitations) {
    const [branch, count] = [...unavailableByBranch(report.subAgents)].sort(
      (left, right) => right[1] - left[1],
    )[0] ?? ["", 0];
    add(
      "warning",
      "citations-unavailable",
      `${integrity.unavailableCitations} citations unavailable`,
      `Most in ${branch} (${count}).`,
      QUALITY_ANCHOR,
    );
  }
  if (
    total.admitted !== null &&
    total.admitted >= MIN_ADMITTED_FOR_READ_CHECK &&
    total.openedPercent !== null &&
    total.openedPercent < LOW_READ_PERCENT
  ) {
    add(
      "warning",
      "low-read-percent",
      "Few admitted sources were opened",
      `${total.opened} of ${total.admitted} admitted sources opened (${total.openedPercent}%, below ${LOW_READ_PERCENT}%).`,
      QUALITY_ANCHOR,
    );
  }
  for (const branchId of efficiency.shallowBranches) {
    add(
      "info",
      "branch-shallow",
      `Shallow branch: ${branchId}`,
      `Used under ${SHALLOW_SEARCH_SHARE * 100}% of its searches and opened at most ${SHALLOW_OPENED_MAX} page.`,
      BRANCHES_ANCHOR,
    );
  }
  if (verification) verificationItems(verification, add);
}

function verificationItems(
  verification: NonNullable<DeepResearchQuality["verification"]>,
  add: AddAttention,
): void {
  const unsupported = verification.unsupported + verification.unresolved;
  if (unsupported > 0) {
    add(
      "warning",
      "claims-unsupported",
      "Claims without support",
      `${verification.unsupported} unsupported, ${verification.unresolved} unresolved.`,
      QUALITY_ANCHOR,
    );
  }
  if (verification.conflicted > 0) {
    add(
      "warning",
      "claims-conflicted",
      "Claims in conflict",
      `${verification.conflicted} claims conflict between sources.`,
      QUALITY_ANCHOR,
    );
  }
  if (verification.uncoveredObjectives > 0) {
    add(
      "warning",
      "objectives-uncovered",
      "Objectives not covered",
      `${verification.uncoveredObjectives} objectives have no supported finding.`,
      QUALITY_ANCHOR,
    );
  }
}
