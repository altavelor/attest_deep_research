import {
  PLAN_REVIEW_LIMITS,
  ResearchBudgetOwner,
  admittedLevel,
  branchLevels,
  budgetLimits,
  nextReadyExecution,
  openWorks,
  reviewDue,
  type BranchExecution,
  type PlanProposal,
  type ResearchPlan,
  type ResearchPlanMode,
  type ResearchState,
} from "@core/research/deepResearch";
import { redactSensitiveText } from "@shared";
import type { ResearchResumeEntry } from "./researchResume";
import { runSchedulingPhase, type SchedulingPhase } from "./researchScheduling";

export interface ReviewedGathering {
  phase: Omit<SchedulingPhase, "executions" | "works" | "admit">;
  state(): ResearchState;
  commit(patch: Partial<ResearchState>): Promise<ResearchState>;
  mode(): ResearchPlanMode;
  propose(state: ResearchState): Promise<PlanProposal>;
  createId(prefix: string): string;
}

/**
 * Tells whether a turn gathers under plan review: a research approved with review state that
 * resumes into gathering before any hypothesis.
 */
export function gathersUnderReview(start: ResearchState, entry: ResearchResumeEntry): boolean {
  return Boolean(start.review) && entry.phase === "gathering" && !start.discovery;
}

/**
 * Builds the budget of a research turn. Under plan review it holds the preset's reserve and shares
 * the other searches over the branches no review added.
 */
export function turnBudget(
  plan: ResearchPlan,
  nowMs: () => number,
  underReview: boolean,
): ResearchBudgetOwner {
  const shared = plan.branches.filter(
    (branch) => branch.enabled && !(underReview && branch.origin),
  );
  const { reserveSearches, reserveModelRounds, addedBranches } = PLAN_REVIEW_LIMITS[plan.preset];
  return new ResearchBudgetOwner(
    budgetLimits(plan),
    nowMs,
    shared.length,
    underReview
      ? { searches: reserveSearches, modelRounds: reserveModelRounds, steps: addedBranches }
      : undefined,
  );
}

/**
 * Gathers a research under plan review: while changes can still be proposed, branches start level
 * by level and a review follows each level, which deferred and held works do not keep open. Returns
 * the state paused on a proposal, or null once gathering is over and the reserve is released.
 */
export async function gatherUnderReview(
  gathering: ReviewedGathering,
): Promise<ResearchState | null> {
  const { phase } = gathering;
  const { plan, owner } = phase;
  const levels = branchLevels(plan);
  const { searchesTotal } = budgetLimits(plan);
  let reserveHeld = true;
  const reviewPossible = (): boolean =>
    reserveHeld &&
    gathering.mode() !== "strict" &&
    gathering.state().review!.rounds < PLAN_REVIEW_LIMITS[plan.preset].reviews &&
    owner.snapshot().consumed.searches < searchesTotal;
  const admits = (execution: BranchExecution): boolean => {
    if (!reviewPossible()) return true;
    const { executions, review } = gathering.state();
    return levels.get(execution.branchId)! <= admittedLevel(plan, executions, review!);
  };
  for (;;) {
    const heldBack = new Set<string>();
    const { deferred, held } = await runSchedulingPhase({
      ...phase,
      executions: gathering.state().executions,
      works: openWorks(gathering.state(), redactSensitiveText),
      admit: (execution) => {
        const admitted = admits(execution);
        if (!admitted) heldBack.add(execution.workId);
        return admitted;
      },
    });
    if (phase.turnSignal.aborted || owner.snapshot().closed) break;
    const { executions, review } = gathering.state();
    const level = reviewPossible()
      ? reviewDue(plan, executions, review!, new Set([...deferred, ...held]))
      : null;
    if (level !== null) {
      const paused = await reviewLevel(gathering, level);
      if (paused) return paused;
    } else if (
      !hasReadyWork(plan, executions, (entry) => heldBack.has(entry.workId) && admits(entry))
    ) {
      if (!reserveHeld || deferred.size === 0) break;
      reserveHeld = false;
      owner.releaseReserve();
    }
  }
  owner.releaseReserve();
  return null;
}

/**
 * Reviews the plan after a level and stores the round and the level, unless the turn was cancelled
 * meanwhile. A proposal with changes is committed with its pending decision and the paused state
 * returned, but only while the mode still allows proposals; otherwise null.
 */
async function reviewLevel(
  gathering: ReviewedGathering,
  level: number,
): Promise<ResearchState | null> {
  const state = gathering.state();
  const proposal = await gathering.propose(state);
  gathering.phase.turnSignal.throwIfAborted();
  const review = { reviewedLevel: level, rounds: state.review!.rounds + 1, proposal: null };
  const offered = proposal.add.length > 0 || proposal.cancel.length > 0;
  if (!offered || gathering.mode() === "strict") {
    await gathering.commit({ review });
    return null;
  }
  return gathering.commit({
    review: { ...review, proposal },
    pending: {
      decisionId: gathering.createId("decision"),
      kind: "plan-review",
      artifactRevision: state.plan!.revision,
    },
  });
}

/** Tells whether a pending execution that passes the filter is ready to start. */
function hasReadyWork(
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  passes: (execution: BranchExecution) => boolean,
): boolean {
  const candidates = executions.filter((entry) => entry.state !== "pending" || passes(entry));
  return nextReadyExecution(candidates, plan) !== null;
}
