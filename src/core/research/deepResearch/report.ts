import { isRetiredClosure } from "./budgetLimits";
import { findingExcerpt } from "./findingBounds";
import { MAX_RESEARCH_TEXT_CHARS, isResearchPreset } from "./limits";
import { inertMarkdown, literalMarkdown } from "./literalMarkdown";
import { label, type ResearchLabels } from "./reportLabels";
import type {
  BranchExecution,
  BranchFinding,
  ResearchMissingBranch,
  ResearchReportScale,
  ResearchBudgetState,
  ResearchPlan,
  ResearchReport,
  ResearchState,
  StalePlanDecisionPayload,
} from "./types";

const HOUR_MS = 3_600_000;
const MAX_TITLE_CHARS = 200;
const WEB_STALE_MS = 24 * HOUR_MS;
const INDEX_STALE_MS = 7 * 24 * HOUR_MS;
const MAX_UNWRITTEN_CHARS = 60_000;

export type ReportDecision =
  | { kind: "failed"; reason: string }
  | {
      kind: "report";
      quality: ResearchReport["quality"];
      completedBranches: string[];
      missingBranches: ResearchMissingBranch[];
    };

/**
 * Decides what a finished run yields: only a run without a completed branch fails. The report is
 * complete when no required branch is missing; otherwise it is partial.
 */
export function reportDecision(
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  stopReason: string,
  labels: ResearchLabels,
): ReportDecision {
  const completed = executions.filter((execution) => execution.state === "completed");
  if (completed.length === 0) {
    return { kind: "failed", reason: label(labels, "noBranchCompleted", { reason: stopReason }) };
  }
  const missing = executions.filter((execution) => execution.state !== "completed");
  const required = new Set(
    plan.branches
      .filter((branch) => branch.priority === "required")
      .map((branch) => branch.branchId),
  );
  return {
    kind: "report",
    quality: missing.some((execution) => required.has(execution.branchId)) ? "partial" : "complete",
    completedBranches: completed.map((execution) => execution.branchId),
    missingBranches: missing.map((execution) => {
      const title = plan.branches.find((branch) => branch.branchId === execution.branchId)?.title;
      return {
        branchId: execution.branchId,
        reason: execution.terminalReason ?? stopReason,
        ...(title ? { title: title.slice(0, MAX_TITLE_CHARS) } : {}),
      };
    }),
  };
}

/**
 * Tells whether a paused research can be written up from what it collected: it gathers, discovers
 * or reviews its draft, waits on no decision and has a completed branch, which always carries its
 * finding.
 */
export function canReportFromCollected(state: ResearchState): boolean {
  return (
    (state.phase === "gathering" || state.phase === "discovering" || state.phase === "reviewing") &&
    state.pending === null &&
    state.executions.some((execution) => execution.state === "completed")
  );
}

/** Records the scale a report is read against: the plan's objectives and the research time. */
export function reportScale(plan: ResearchPlan, activeMs: number): ResearchReportScale {
  return {
    objectives: plan.objectives.length,
    activeMs: Math.max(0, Math.floor(activeMs)),
    activeLimitMs: 0,
  };
}

/** Names why the run stopped, from the budget closure or the normal end of the plan. */
export function stopReasonOf(budget: ResearchBudgetState | null, labels: ResearchLabels): string {
  const closed = budget?.closed;
  if (!closed || isRetiredClosure(closed)) return labels.stopSettled;
  if (closed.reason === "user") return labels.stopUser;
  return label(labels, "stopBudget", { dimension: dimensionName(closed.dimension, labels) });
}

function dimensionName(dimension: string | null, labels: ResearchLabels): string {
  if (dimension === "branchAttempts") return labels.dimensionBranchAttempts;
  if (dimension === "modelRounds") return labels.dimensionModelRounds;
  if (dimension === "searches") return labels.dimensionSearches;
  return dimension ?? labels.dimensionBudget;
}

/**
 * Builds the message that replaces a report no model wrote: the reason, then the findings of every
 * completed branch in collapsed callouts that share at most 60,000 characters. A retryable message
 * also tells that the report can be written again or the research cancelled.
 */
export function formatWithoutModel(
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  reason: string,
  labels: ResearchLabels,
  retryable = false,
): string {
  const notice = label(labels, "turnReportUnwritten", { reason: literalMarkdown(reason) });
  const head = retryable ? notice : notice.split("\n\n")[0]!;
  const listed = executions.filter(
    (execution) => execution.state === "completed" && execution.finding,
  );
  const share = Math.floor((MAX_UNWRITTEN_CHARS - head.length) / listed.length) - 2;
  const callouts = listed.map((execution) => {
    const title = plan.branches.find((branch) => branch.branchId === execution.branchId)?.title;
    return materialsCallout(title ?? execution.branchId, execution.finding!, labels, share);
  });
  return [head, ...callouts].join("\n\n");
}

/** Quotes one finding as inert Markdown under a collapsed title, marked when shortened. */
function materialsCallout(
  title: string,
  finding: BranchFinding,
  labels: ResearchLabels,
  share: number,
): string {
  const shownTitle = literalMarkdown(findingExcerpt(title, MAX_TITLE_CHARS).text);
  const heading = `> [!note]- ${label(labels, "materialsNote", { title: shownTitle })}`;
  const quoted = inertMarkdown(finding.text.trim())
    .split(/\r\n?|\n/u)
    .map((line) => `> ${line}`)
    .join("\n");
  const { text, omitted } = findingExcerpt(quoted, Math.max(0, share - heading.length - 2));
  const shortened = omitted + (finding.omittedChars ?? 0) > 0;
  return `${heading}\n${text}${shortened ? "…" : ""}`;
}

/**
 * Tells whether an approved plan is too old to continue without a decision: 24 hours with an
 * enabled web branch, seven days otherwise. The boundary itself counts as stale.
 */
export function isPlanStale(plan: ResearchPlan, now: string): boolean {
  if (!plan.approvedAt) return false;
  const web = plan.branches.some((branch) => branch.enabled && branch.sourceScope !== "indexOnly");
  const age = Date.parse(now) - Date.parse(plan.approvedAt);
  return age >= (web ? WEB_STALE_MS : INDEX_STALE_MS);
}

/** Reads the untrusted payload of a stale-plan decision, or returns null when it is malformed. */
export function parseStalePlanPayload(value: unknown): StalePlanDecisionPayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { action, preset, instruction } = value as Record<string, unknown>;
  if (action === "continue" || action === "cancel") return { action };
  if (action !== "replan" || (preset !== undefined && !isResearchPreset(preset))) return null;
  if (
    instruction !== undefined &&
    instruction !== null &&
    (typeof instruction !== "string" || instruction.length > MAX_RESEARCH_TEXT_CHARS)
  )
    return null;
  return {
    action,
    ...(preset !== undefined ? { preset } : {}),
    ...(instruction !== undefined ? { instruction } : {}),
  };
}
