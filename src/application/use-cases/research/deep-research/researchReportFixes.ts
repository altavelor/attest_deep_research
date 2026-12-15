import {
  applyReportFixes,
  openWorks,
  planReportFixes,
  skipUnrunFixes,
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
  createId: (prefix: string) => string;
}

export type ReportFixOutcome = "paused" | { restart: ResearchState };

/**
 * Plans, for the research remarks of the round just stored, as many fix branches as the budget can
 * start. `auto` mode adds them and returns the state to run again from; when one needs approval, and
 * in `propose` mode, they are stored for the user to choose from. Null, in `strict` mode or without
 * a branch, leaves every remark to the rewrite.
 */
export async function addReportFixes(deps: ReportFixDeps): Promise<ReportFixOutcome | null> {
  const mode = deps.mode();
  if (mode === "strict") return null;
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
  if (fixes.length === 0) return null;
  if (mode === "auto" && !fixes.some((fix) => fix.needsApproval)) {
    const next = applyReportFixes(deps.state(), fixes, deps.request.now.toISOString());
    const restart = await deps.commit({
      plan: next.plan,
      executions: next.executions,
      reportReview: next.reportReview,
    });
    return { restart };
  }
  const { rounds } = reportReview!;
  await deps.commit({
    reportReview: {
      ...reportReview!,
      rounds: [...rounds.slice(0, -1), { ...rounds.at(-1)!, proposal: fixes }],
    },
    pending: {
      decisionId: deps.createId("decision"),
      kind: "report-review",
      artifactRevision: plan!.revision,
    },
  });
  return "paused";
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
  if (open().length === 0) return;
  await deps.commit({ executions: skipUnrunFixes(deps.state(), phase.labels!.reviewFixNotRun) });
}
