import { applyParams, type MessageParams } from "@core/i18n";

export const ENGLISH_RESEARCH_LABELS = {
  stopReasonLine: "Stop reason: {reason}",
  stopSettled: "All scheduled branches settled.",
  stopUser: "Stopped by the user.",
  stopBudget: "The research budget is exhausted ({dimension}).",
  noBranchCompleted: "No branch completed. {reason}",
  partialReport: "Partial report: required branches are missing ({branches}).",
  removedCitations: "{count} citation(s) without a source in the findings were removed.",
  reportTruncated: "The report was cut by the output limit and may be incomplete.",
  shortenedFindings: "Some collected material was shortened before the summary. Topics: {topics}.",
  uncitedFindings:
    "The findings on {topics} cite no checkable source, so their claims are not verified.",
  turnCancelled: "Research cancelled.",
  turnPlanUpdated: "Plan updated to revision {revision}.",
  turnPlanRegenerated: "Plan regenerated (revision {revision}).",
  turnPlanStale: "The approved plan is old; continue anyway, replan or cancel the research.",
  turnNewPlan: "A new plan is ready for review.",
  turnFailed: "Research failed: {reason}",
  turnNeedsClarification: "The research needs clarification: {count} question(s).",
  turnPlanReady: "Research plan ready for review: {count} branches.",
  turnPlanReview: "The research proposes {count} plan change(s) for your decision.",
  turnReportReview: "The review proposes {count} fixes. Choose which to run.",
  turnReportUnwritten:
    "The report was not written: {reason}\n\nYou can write it again, or cancel the research before starting a new one.",
  materialsNote: "Collected material: {title}",
  cancelledByUser: "Cancelled by the user.",
  interruptedPlanning: "Interrupted during planning.",
  stoppedDrafting: "Stopped while drafting the plan.",
  planFailed: "The plan could not be generated.",
  dimensionBranchAttempts: "branch attempts",
  dimensionModelRounds: "model rounds",
  dimensionSearches: "searches",
  dimensionBudget: "budget",
  dependsOnFailed: 'Depends on "{title}", which did not complete.',
  cancelledByReview: "Cancelled by the plan review: {reason}",
  reviewFixNotRun: "The fix did not run before the report was revised.",
  attemptAbandoned: "The attempt did not stop in time and was abandoned.",
  attemptFailed: "The attempt failed: {reason}",
  attemptFailedPlain: "The attempt failed.",
  branchUnavailable: "The branch has no source available in this chat.",
  noFindings: "The branch produced no findings.",
} as const;

export type ResearchLabelKey = keyof typeof ENGLISH_RESEARCH_LABELS;

export type ResearchLabels = Readonly<Record<ResearchLabelKey, string>>;

export const RESEARCH_LABEL_KEYS = Object.keys(ENGLISH_RESEARCH_LABELS) as ResearchLabelKey[];

/** Fills the template of one answer label with its parameters. */
export function label(
  labels: ResearchLabels,
  key: ResearchLabelKey,
  params?: MessageParams,
): string {
  return applyParams(labels[key], params);
}
