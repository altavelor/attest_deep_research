import {
  changedReportSections,
  consistencyRemarks,
  splitReportSections,
  staleFigures,
} from "@core/research/deepResearch";
import type { ReportReviewDeps } from "./researchReportReview";
import { skippedReviewCall } from "./reviewCallSkipped";

/**
 * Returns the revised draft with the sections rewritten that still state a figure the revision
 * replaced elsewhere. A pass that cannot be made, fails or yields nothing usable keeps the revision.
 */
export async function keepConsistent(
  deps: Pick<ReportReviewDeps, "owner" | "service" | "request" | "observe">,
  before: string,
  revised: string,
  round: number,
): Promise<string> {
  const sections = splitReportSections(revised);
  const previous = splitReportSections(before);
  const stale = staleFigures(
    previous,
    sections,
    new Set(changedReportSections(previous, sections)),
  );
  if (stale.length === 0) return revised;
  if (!deps.owner.spendFinalization(1)) {
    skippedReviewCall(deps, "consistency", round);
    return revised;
  }
  let count = 0;
  const remarks = consistencyRemarks(stale, sections, (prefix) => `${prefix}-${++count}`);
  return (await deps.service.reconcile(deps.request, sections, remarks, round)) ?? revised;
}
