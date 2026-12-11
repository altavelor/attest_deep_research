import { quoteSourcesOf, type BranchClaim } from "./branchClaims";
import { discoveryText } from "./discoveryBounds";
import { MAX_RESEARCH_BRANCHES, MAX_REVIEW_BRANCHES, PLAN_REVIEW_LIMITS } from "./limits";
import { REPORT_REVIEW_LIMITS } from "./reportReview";
import { MAX_PLAN_TASK_CHARS, MAX_PLAN_TITLE_CHARS, firstJsonObject, positions } from "./planDraft";
import { sendsIndexResultsToWeb } from "./handoff";
import { addedBranches } from "./planEdit";
import type { ResearchPlanMode } from "./planMode";
import { branchLevels, planStages } from "./planStages";
import { isResearchId } from "./planValidation";
import { escapePromptText } from "./promptText";
import { boundedReason } from "./rejection";
import { label, type ResearchLabels } from "./reportLabels";
import { SETTLED_STATES, initialExecutions } from "./schedule";
import type {
  BranchExecution,
  BranchFinding,
  PlanBranchAddition,
  PlanProposal,
  PlanReviewChoice,
  ProposalEvidence,
  ProposedCancel,
  ProposedStep,
  ResearchBranch,
  ResearchPlan,
  ResearchPlanReview,
  ResearchState,
  ResearchTransition,
} from "./types";

export { PLAN_REVIEW_LIMITS };
export type {
  PlanProposal,
  PlanReviewChoice,
  ProposalEvidence,
  ProposedCancel,
  ProposedStep,
  ResearchPlanReview,
};

const MAX_PROPOSAL_REASON_CHARS = 500;
const UNREADABLE_CHARACTERS = /[\p{Cc}\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu;

interface StepDraft {
  addition: PlanBranchAddition;
  expectedOutput: string;
  objectives: readonly string[];
  sourceScope: ResearchBranch["sourceScope"];
  reason: string;
  evidence: ProposalEvidence;
}

/** Returns the review state of a freshly approved research, with no level reviewed yet. */
export function initialPlanReview(): ResearchPlanReview {
  return { reviewedLevel: -1, rounds: 0, proposal: null };
}

/**
 * Returns the highest level whose branches may start while plan changes can still be proposed: the
 * one after the reviewed level, or a higher one where an attempt has already been made.
 */
export function admittedLevel(
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  review: ResearchPlanReview,
): number {
  const levels = branchLevels(plan);
  const started = executions
    .filter((execution) => execution.attempts > 0)
    .map((execution) => levels.get(execution.branchId)!);
  return Math.max(review.reviewedLevel + 1, ...started);
}

/** Tells whether an approved research is still in the gathering phase where plan reviews can run. */
export function canReviewPlanDuringGathering(
  state: ResearchState,
): state is ResearchState & { review: ResearchPlanReview } {
  return state.phase === "gathering" && Boolean(state.review) && !state.discovery;
}

/** Returns how many reviews the preset still allows. */
export function planReviewsLeft(plan: ResearchPlan, rounds: number): number {
  return Math.max(0, PLAN_REVIEW_LIMITS[plan.preset].reviews - rounds);
}

/** Lists the levels with enabled work after which the research can still review the plan. */
export function possibleCheckpoints(
  plan: ResearchPlan,
  mode: ResearchPlanMode,
  research: ResearchState | null,
): readonly number[] {
  if (mode === "strict" || !research) return [];
  let firstLevel = 0;
  let rounds = 0;
  if (research.phase !== "awaiting-approval") {
    if (!canReviewPlanDuringGathering(research)) return [];
    firstLevel = admittedLevel(plan, research.executions, research.review);
    rounds = research.review.rounds;
  }
  return planStages(plan.branches)
    .filter(({ level, nodes }) => level >= firstLevel && nodes.some(({ enabled }) => enabled))
    .slice(0, planReviewsLeft(plan, rounds))
    .map(({ level }) => level);
}

/**
 * Returns the highest unreviewed level up to which every execution is settled or set aside by the
 * budget, or null when there is none or the preset's reviews are used up. The deferred set names
 * the works the budget denied for now; their pending dependants are set aside with them.
 */
export function reviewDue(
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  review: ResearchPlanReview,
  deferred: ReadonlySet<string>,
): number | null {
  if (planReviewsLeft(plan, review.rounds) === 0) return null;
  const levels = branchLevels(plan);
  const levelOf = (execution: BranchExecution): number => levels.get(execution.branchId)!;
  const held = new Set<string>();
  const unfinished: number[] = [];
  for (const execution of [...executions].sort((left, right) => levelOf(left) - levelOf(right))) {
    const waits = plan.branches
      .find((branch) => branch.branchId === execution.branchId)!
      .dependsOn.some((id) => held.has(id));
    if (deferred.has(execution.workId) || (execution.state === "pending" && waits)) {
      held.add(execution.branchId);
    } else if (!SETTLED_STATES.includes(execution.state)) {
      unfinished.push(levelOf(execution));
    }
  }
  const finished =
    unfinished.length > 0 ? Math.min(...unfinished) - 1 : Math.max(-1, ...executions.map(levelOf));
  return finished > review.reviewedLevel ? finished : null;
}

/**
 * Reads the untrusted reply of a plan review, `{"add": [{title, task, expectedOutput, reason,
 * evidence: {branch, quote}, objectives, handoffFrom}], "cancel": [{branch, reason}]}`,
 * dropping every invalid item. An added step must quote a verified claim of a completed branch,
 * keeps that branch's source scope and fits the room left in the plan.
 */
export function parsePlanProposal(text: string, state: ResearchState): PlanProposal {
  const raw = firstJsonObject(text);
  const plan = state.plan;
  if (!raw || !plan) return { add: [], cancel: [] };
  const attempted = Object.keys(state.budget?.attemptsByBranch ?? {});
  return {
    add: proposedSteps(raw.add, plan, state.executions, attempted),
    cancel: proposedCancels(raw.cancel, plan, state.executions),
  };
}

/** Reads the untrusted choice of a plan review decision, or returns null when it is malformed. */
export function parsePlanReviewChoice(value: unknown): PlanReviewChoice | null {
  if (!isRecord(value) || !isIdList(value.add) || !isIdList(value.cancel)) return null;
  return { add: [...value.add], cancel: [...value.cancel] };
}

/**
 * Applies the accepted part of the stored proposal as a new plan revision: accepted steps are
 * appended with pending executions and accepted cancellations skip executions that never started.
 * The proposal is cleared, and a choice naming anything it cannot do is refused.
 */
export function applyPlanProposal(
  state: ResearchState,
  choice: PlanReviewChoice,
  now: string,
  labels: ResearchLabels,
): ResearchTransition {
  const { plan, review } = state;
  const proposal = review?.proposal;
  if (!plan || !proposal) return unofferedChoice();
  const added = proposal.add
    .map((step) => step.branch)
    .filter((branch) => choice.add.includes(branch.branchId));
  const cancels = new Map(
    proposal.cancel
      .filter(
        ({ branchId }) =>
          choice.cancel.includes(branchId) && isCancellable(plan, state.executions, branchId),
      )
      .map(({ branchId, reason }) => [branchId, reason]),
  );
  if (
    !choice.add.every((id) => added.some((branch) => branch.branchId === id)) ||
    !choice.cancel.every((id) => cancels.has(id))
  ) {
    return unofferedChoice();
  }
  const executions = state.executions.map((execution): BranchExecution => {
    const reason = cancels.get(execution.branchId);
    if (reason === undefined) return execution;
    return {
      ...execution,
      state: "skipped",
      terminalReason: boundedReason(label(labels, "cancelledByReview", { reason })),
    };
  });
  return {
    ok: true,
    state: {
      ...state,
      revision: state.revision + 1,
      pending: null,
      plan: { ...plan, revision: plan.revision + 1, branches: [...plan.branches, ...added] },
      executions: [...executions, ...initialExecutions({ ...plan, branches: added })],
      review: { ...review, proposal: null },
      updatedAt: now,
    },
  };
}

/**
 * Returns the choice that adds every step of the pending proposal and cancels nothing, or null when
 * there is no proposal, it adds nothing, or an added step may send notes to the web and so needs the user.
 */
export function autoPlanChoice(state: ResearchState): PlanReviewChoice | null {
  const { plan, review } = state;
  const added = review?.proposal?.add;
  if (!plan || !added || added.length === 0) return null;
  const extended = { ...plan, branches: [...plan.branches, ...added.map((step) => step.branch)] };
  if (added.some((step) => step.mayCarryNotes || sendsIndexResultsToWeb(extended, step.branch))) {
    return null;
  }
  return { add: added.map((step) => step.branch.branchId), cancel: [] };
}

function unofferedChoice(): ResearchTransition {
  return {
    ok: false,
    code: "research-invalid-decision",
    message: "The decision names a change the proposal does not offer.",
  };
}

/** Returns how many steps reviews may still add within the preset's cap and the plan's branch total. */
export function addedStepRoom(plan: ResearchPlan): number {
  const added = plan.branches.filter((branch) => branch.origin === "review").length;
  return Math.max(
    0,
    Math.min(
      PLAN_REVIEW_LIMITS[plan.preset].addedBranches - added,
      MAX_RESEARCH_BRANCHES - plan.branches.length,
    ),
  );
}

/** Returns how many branches a report review may still add within the preset's caps and the plan's branch total. */
export function reportFixRoom(plan: ResearchPlan): number {
  const added = plan.branches.filter((branch) => branch.origin === "review").length;
  return Math.max(
    0,
    Math.min(
      MAX_REVIEW_BRANCHES[plan.preset] - added,
      MAX_RESEARCH_BRANCHES - plan.branches.length,
      REPORT_REVIEW_LIMITS[plan.preset].fixBranches,
    ),
  );
}

/**
 * Accepts the valid proposed steps within the review's remaining cap and the plan's branch total,
 * on identifiers without recorded attempts, which a replaced plan may have left behind.
 */
function proposedSteps(
  value: unknown,
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  attempted: readonly string[],
): ProposedStep[] {
  const completed = new Map(
    executions
      .filter((execution) => execution.state === "completed")
      .map((execution) => [execution.branchId, execution.finding!]),
  );
  const drafts = list(value)
    .flatMap((entry) => stepDraft(entry, plan, completed) ?? [])
    .slice(0, addedStepRoom(plan));
  return addedBranches(
    plan.branches,
    drafts.map((draft) => draft.addition),
    attempted,
  ).map((branch, index) => {
    const { expectedOutput, objectives, sourceScope, reason, evidence } = drafts[index]!;
    return {
      branch: { ...branch, expectedOutput, objectives, sourceScope, origin: "review" },
      reason,
      evidence,
      mayCarryNotes: false,
    };
  });
}

function stepDraft(
  value: unknown,
  plan: ResearchPlan,
  completed: ReadonlyMap<string, BranchFinding>,
): StepDraft | null {
  if (!isRecord(value) || !isRecord(value.evidence)) return null;
  const source = plan.branches.find(
    (branch) => branch.branchId === (value.evidence as Record<string, unknown>).branch,
  );
  const claim = source && quotedClaim(completed.get(source.branchId), value.evidence.quote);
  const title = modelText(value.title, MAX_PLAN_TITLE_CHARS);
  const task = modelText(value.task, MAX_PLAN_TASK_CHARS);
  const reason = modelText(value.reason, MAX_PROPOSAL_REASON_CHARS);
  if (!source || !claim || !title || !task || !reason) return null;
  const finished = (ids: unknown): string[] =>
    list(ids).filter((id): id is string => completed.has(id as string));
  const handoffFrom = [source.branchId, ...finished(value.handoffFrom)];
  return {
    addition: {
      title,
      task,
      dependsOn: handoffFrom,
      handoffFrom,
    },
    expectedOutput: modelText(value.expectedOutput, MAX_PLAN_TASK_CHARS),
    objectives: positions(value.objectives, plan.objectives.length).map(
      (at) => plan.objectives[at]!,
    ),
    sourceScope: source.sourceScope,
    reason,
    evidence: {
      branchId: source.branchId,
      claim: claim.text,
      quote: claim.quote,
      citationTokens: [...quoteSourcesOf(claim)],
      sites: [],
    },
  };
}

/** Returns the claim of a finding whose verified quote the reply repeats, as stored or as escaped. */
function quotedClaim(
  finding: BranchFinding | undefined,
  stated: unknown,
): (BranchClaim & { quote: string }) | undefined {
  if (typeof stated !== "string") return undefined;
  const wanted = stated.trim();
  return finding?.claims?.find(
    (claim): claim is BranchClaim & { quote: string } =>
      claim.quote !== null &&
      [claim.quote, escapePromptText(claim.quote)].some((quote) => quote.trim() === wanted),
  );
}

function proposedCancels(
  value: unknown,
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
): ProposedCancel[] {
  const cancels = new Map<string, ProposedCancel>();
  for (const entry of list(value)) {
    if (!isRecord(entry) || typeof entry.branch !== "string") continue;
    const reason = modelText(entry.reason, MAX_PROPOSAL_REASON_CHARS);
    if (reason && isCancellable(plan, executions, entry.branch)) {
      cancels.set(entry.branch, { branchId: entry.branch, reason });
    }
  }
  return [...cancels.values()];
}

/** Tells whether a branch is optional and its execution still waits for its first attempt. */
function isCancellable(
  plan: ResearchPlan,
  executions: readonly BranchExecution[],
  branchId: string,
): boolean {
  return (
    plan.branches.some(
      (branch) => branch.branchId === branchId && branch.priority === "optional",
    ) &&
    executions.some(
      (execution) =>
        execution.branchId === branchId &&
        execution.state === "pending" &&
        execution.attempts === 0,
    )
  );
}

function modelText(value: unknown, max: number): string {
  return typeof value === "string"
    ? discoveryText(value.replace(UNREADABLE_CHARACTERS, " "), max)
    : "";
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_RESEARCH_BRANCHES && value.every(isResearchId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
