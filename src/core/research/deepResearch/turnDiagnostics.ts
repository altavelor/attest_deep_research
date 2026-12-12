import type {
  DeepResearchChildRunDiagnostic,
  DeepResearchDiagnostics,
  DeepResearchQuality,
  DeepResearchTurnKind,
  DeepResearchWorkDiagnostic,
} from "@core/diagnostics";
import { MAX_QUALITY_UNCITED_BRANCHES } from "@core/diagnosticsQuality";
import {
  MAX_REVIEW_DIAGNOSTIC_ROUNDS,
  type ReviewCallDiagnostic,
  type ReviewDiagnostics,
} from "@core/diagnosticsReview";
import type {
  BranchExecution,
  BudgetDimension,
  ResearchLimits,
  ResearchPlan,
  ResearchReport,
  ResearchState,
} from "./types";
import type { ResearchReportReview } from "./reportReviewTypes";
import { budgetLimits } from "./budgetLimits";
import { stopReasonOf } from "./report";
import { ENGLISH_RESEARCH_LABELS } from "./reportLabels";

export const MAX_DIAGNOSTIC_TEXT_CHARS = 200;
export const MAX_DIAGNOSTIC_WORKS = 60;
export const MAX_DIAGNOSTIC_RUNS_PER_WORK = 6;
export const MAX_DIAGNOSTIC_ENTRIES = 40;
export const MAX_DIAGNOSTIC_ID_CHARS = 80;
export const MAX_DIAGNOSTIC_DEPENDENCIES = 10;
export const MAX_DIAGNOSTIC_DEPENDENCY_CHARS = 64;

const LIMIT_OF: Record<BudgetDimension, keyof ResearchLimits | null> = {
  branchAttempts: "attemptsTotal",
  modelRounds: "modelRoundsTotal",
  searches: "searchesTotal",
  evidenceItems: null,
};

export interface DeepResearchTurnRecord {
  turnKind: DeepResearchTurnKind;
  before: ResearchState | null;
  after: ResearchState | null;
  runs: ReadonlyMap<string, readonly DeepResearchChildRunDiagnostic[]>;
  review?: ResearchReportReview | null;
  reviewCalls?: readonly ReviewCallDiagnostic[];
}

/** Cuts an untrusted or free-form text to the diagnostic bound. */
export function boundDiagnosticText(text: string): string {
  return cutText(text, MAX_DIAGNOSTIC_TEXT_CHARS);
}

/** Cuts a session or run id to the diagnostic id bound. */
export function boundDiagnosticId(id: string): string {
  return cutText(id, MAX_DIAGNOSTIC_ID_CHARS);
}

function cutText(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/**
 * Summarizes one Deep Research turn from the research states before and after it and the branch
 * attempts it ran. Only sizes and counts of findings are kept, never their text, and every string
 * and list is bounded.
 */
export function deepResearchTurnDiagnostics(
  record: DeepResearchTurnRecord,
): DeepResearchDiagnostics {
  const state = record.after ?? record.before;
  const plan = state?.plan ?? null;
  const works = state ? workDiagnostics(state, record.runs) : [];
  const review = state?.reportReview ?? record.review ?? null;
  return {
    researchId: state?.researchId ?? null,
    turnKind: record.turnKind,
    phaseBefore: record.before?.phase ?? null,
    phaseAfter: record.after?.phase ?? null,
    terminalReason: optionalText(state?.terminalReason ?? null),
    stopReason: state?.budget ? stopReasonOf(state.budget, ENGLISH_RESEARCH_LABELS) : null,
    summaryFailure: optionalText(state?.report?.summaryFailure ?? state?.reportFailure ?? null),
    ...(state?.report ? { quality: qualityDiagnostics(state.report) } : {}),
    ...(review ? { review: reviewDiagnostics(review, record.reviewCalls ?? []) } : {}),
    plan: plan && {
      revision: plan.revision,
      preset: plan.preset,
      limits: { ...budgetLimits(plan) },
      branches: plan.branches.slice(0, MAX_DIAGNOSTIC_ENTRIES).map((branch) => ({
        branchId: boundDiagnosticText(branch.branchId),
        title: boundDiagnosticText(branch.title),
        sourceScope: branch.sourceScope,
        enabled: branch.enabled,
        priority: branch.priority,
        ...(branch.dependsOn.length > 0
          ? {
              dependsOn: branch.dependsOn
                .slice(0, MAX_DIAGNOSTIC_DEPENDENCIES)
                .map((id) => cutText(id, MAX_DIAGNOSTIC_DEPENDENCY_CHARS)),
            }
          : {}),
      })),
    },
    budget: state?.budget
      ? {
          consumed: (Object.keys(LIMIT_OF) as BudgetDimension[]).map((dimension) => ({
            dimension,
            used: state.budget!.consumed[dimension],
            limit: limitOf(plan, LIMIT_OF[dimension]),
          })),
          activeMs: state.budget.activeMs,
          activeLimitMs: null,
          closedReason: state.budget.closed?.reason ?? null,
          closedDimension: optionalText(state.budget.closed?.dimension ?? null),
          openAllocations: state.budget.openAllocations.length,
        }
      : null,
    works: works.slice(0, MAX_DIAGNOSTIC_WORKS),
    omittedWorks: Math.max(0, works.length - MAX_DIAGNOSTIC_WORKS),
    hypotheses: (state?.discovery?.hypotheses ?? [])
      .slice(0, MAX_DIAGNOSTIC_ENTRIES)
      .map((entry) => ({
        hypothesisId: boundDiagnosticText(entry.hypothesisId),
        status: entry.status,
      })),
    cycleDecisions: (state?.discovery?.cycles ?? [])
      .slice(0, MAX_DIAGNOSTIC_ENTRIES)
      .map((cycle) => ({
        ordinal: cycle.ordinal,
        decision: cycle.decision,
        reason: boundDiagnosticText(cycle.reason),
      })),
  };
}

/** Summarizes the stored report review with the model calls of the turn; a remark keeps whether it had a quote, never the quote. */
function reviewDiagnostics(
  review: ResearchReportReview,
  calls: readonly ReviewCallDiagnostic[],
): ReviewDiagnostics {
  return {
    draftChars: review.draft.length,
    done: review.done,
    rounds: review.rounds.slice(0, MAX_REVIEW_DIAGNOSTIC_ROUNDS).map((round, index) => ({
      round: index + 1,
      revised: round.revised,
      declined: round.declined === true,
      branches: (round.branches ?? [])
        .slice(0, MAX_DIAGNOSTIC_ENTRIES)
        .map((branchId) => boundDiagnosticText(branchId)),
      remarks: round.remarks.map((remark) => ({
        section: remark.section,
        needs: remark.needs,
        problem: boundDiagnosticText(remark.problem),
        quoted: remark.quote !== null,
      })),
    })),
    calls: calls.slice(0, MAX_DIAGNOSTIC_ENTRIES),
  };
}

function workDiagnostics(
  state: ResearchState,
  runs: ReadonlyMap<string, readonly DeepResearchChildRunDiagnostic[]>,
): DeepResearchWorkDiagnostic[] {
  const work = (kind: DeepResearchWorkDiagnostic["kind"]) => (execution: BranchExecution) =>
    workDiagnostic(kind, execution, state, runs.get(execution.workId) ?? []);
  return [
    ...state.executions.map(work("gather")),
    ...(state.discovery?.executions ?? []).map(work("test")),
  ];
}

function workDiagnostic(
  kind: DeepResearchWorkDiagnostic["kind"],
  execution: BranchExecution,
  state: ResearchState,
  runs: readonly DeepResearchChildRunDiagnostic[],
): DeepResearchWorkDiagnostic {
  const session =
    execution.runRef?.sessionId ??
    (execution.state === "running" ? state.sessionByBranch[execution.branchId] : undefined);
  const runner =
    execution.path === "sub-agent"
      ? `sub-agent ${session ?? "unknown"}`
      : (execution.path ?? "none");
  return {
    workId: boundDiagnosticText(execution.workId),
    kind,
    branchId: boundDiagnosticText(execution.branchId),
    runner: boundDiagnosticText(runner),
    state: execution.state,
    terminalReason: optionalText(execution.terminalReason),
    attempts: execution.attempts,
    findingChars: execution.finding?.text.length ?? 0,
    citationTokens: execution.finding?.citationTokens.length ?? 0,
    ...(execution.finding
      ? {
          unreadSources:
            execution.finding.unreadSourceCount ?? execution.finding.unreadSources?.length ?? 0,
          ...(execution.finding.citedUnreadSources === undefined
            ? {}
            : { citedUnreadSources: execution.finding.citedUnreadSources }),
          ...(execution.finding.unreadCitedTokens === undefined
            ? {}
            : { citedUnreadTokens: execution.finding.unreadCitedTokens.length }),
        }
      : {}),
    partial: execution.finding?.partial ?? false,
    runs: runs.slice(-MAX_DIAGNOSTIC_RUNS_PER_WORK),
  };
}

function qualityDiagnostics({ stats, verification }: ResearchReport): DeepResearchQuality {
  return {
    report: stats
      ? {
          sourcesFound: stats.sourcesFound,
          sourcesCited: stats.sourcesCited,
          documentsOpened: stats.documentsOpened,
          removedCitations: stats.removedCitations,
          uncitedBranches: stats.uncitedBranches
            .slice(0, MAX_QUALITY_UNCITED_BRANCHES)
            .map((branch) => ({
              branchId: boundDiagnosticText(branch.branchId),
              title: boundDiagnosticText(branch.title),
            })),
        }
      : null,
    verification: verification
      ? {
          supported: verification.supported,
          conflicted: verification.conflicted,
          unsupported: verification.unsupported,
          unresolved: verification.unresolved,
          uncoveredObjectives: verification.uncoveredObjectives.length,
          ...(verification.coveredObjectives === undefined
            ? {}
            : { coveredObjectives: verification.coveredObjectives }),
        }
      : null,
  };
}

function limitOf(plan: ResearchPlan | null, key: keyof ResearchLimits | null): number | null {
  if (key === null) return null;
  return plan ? budgetLimits(plan)[key] : 0;
}

function optionalText(text: string | null): string | null {
  return text === null ? null : boundDiagnosticText(text);
}
