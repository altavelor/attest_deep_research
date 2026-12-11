import {
  applyReportFixes,
  openWorks,
  planReportFixes,
  splitReportSections,
  type ReportReviewRound,
  type ResearchBudgetOwner,
  type ResearchPlanMode,
  type ResearchState,
} from "@core/research/deepResearch";
import { redactSensitiveText } from "@shared";
import { runSchedulingPhase } from "./researchScheduling";
import type { TurnScope } from "./researchTurnScope";

export interface ReportFixDeps {
  state(): ResearchState;
  commit(patch: Partial<ResearchState>): Promise<ResearchState>;
  owner: ResearchBudgetOwner;
  scope: TurnScope;
  request: { now: Date };
  mode(): ResearchPlanMode;
  createId(prefix: string): string;
}

/**
 * In `auto` mode adds plan branches for the research remarks of the round just stored, as many as
 * the budget can start, and returns the state the turn must run again from. It returns null, which
 * leaves every remark to the rewrite, when there is no branch to add or one of them needs approval.
 */
export async function addReportFixes(deps: ReportFixDeps): Promise<ResearchState | null> {
  if (deps.mode() !== "auto") return null;
  const { plan, executions, reportReview } = deps.state();
  const planned = planReportFixes(
    plan!,
    executions,
    reportReview!.rounds.at(-1)!.remarks,
    splitReportSections(reportReview!.draft),
    deps.createId,
  );
  let count = planned.length;
  while (count > 0 && !deps.owner.canStartWork(count)) count -= 1;
  const fixes = planned.slice(0, count);
  if (fixes.length === 0 || fixes.some((fix) => fix.needsApproval)) return null;
  const next = applyReportFixes(deps.state(), fixes, deps.request.now.toISOString());
  return deps.commit({
    plan: next.plan,
    executions: next.executions,
    reportReview: next.reportReview,
  });
}

/**
 * Runs the agents of a round's branches that are still open, then skips each one that did not
 * settle, so that none stays waiting after the revision. A stopped turn throws and leaves them open.
 */
export async function runReportFixes(
  deps: ReportFixDeps,
  { branches }: ReportReviewRound,
): Promise<void> {
  const ids = new Set(branches);
  const open = () =>
    openWorks(deps.state(), redactSensitiveText).filter((work) => ids.has(work.branchId));
  const works = open();
  if (works.length === 0) return;
  const { phase } = deps.scope;
  await runSchedulingPhase({ ...phase, executions: deps.state().executions, works });
  phase.turnSignal.throwIfAborted();
  const unsettled = new Set(open().map((work) => work.workId));
  if (unsettled.size === 0) return;
  await deps.commit({
    executions: deps
      .state()
      .executions.map((execution) =>
        unsettled.has(execution.workId)
          ? { ...execution, state: "skipped", terminalReason: phase.labels!.reviewFixNotRun }
          : execution,
      ),
  });
}
