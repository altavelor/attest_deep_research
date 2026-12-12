import { readBranch } from "./branchValidation";
import { MAX_BRANCH_CLAIM_CHARS } from "./branchClaims";
import { MAX_RESEARCH_BRANCHES, MAX_RESEARCH_TEXT_CHARS, PLAN_REVIEW_LIMITS } from "./limits";
import { addedStepRoom } from "./planReview";
import { isResearchId, isRevision, validatePlan } from "./planValidation";
import { MAX_CLAIM_QUOTE_CHARS, MAX_CLAIM_TOKENS } from "./verification";
import type {
  PendingDecision,
  PlanProposal,
  ProposalEvidence,
  ProposedCancel,
  ProposedStep,
  ResearchPlan,
  ResearchPlanReview,
} from "./types";

export const MAX_PROPOSAL_SITES = 8;
const MAX_TOKEN_CHARS = 200;

/**
 * Reads the stored plan review of an approved plan; a state without one reads as null. Returns
 * undefined when a field is over its bound, or when the stored proposal could not be applied to
 * the plan, adds more steps than a plan review may, or would give an added step more than its
 * evidence branch has.
 */
export function readPlanReview(
  value: unknown,
  plan: ResearchPlan | null,
): ResearchPlanReview | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || !plan?.approvedAt) return undefined;
  const { reviewedLevel, rounds } = value;
  if (
    !Number.isSafeInteger(reviewedLevel) ||
    (reviewedLevel as number) < -1 ||
    (reviewedLevel as number) >= MAX_RESEARCH_BRANCHES ||
    !isRevision(rounds) ||
    rounds > PLAN_REVIEW_LIMITS[plan.preset].reviews
  ) {
    return undefined;
  }
  const proposal = value.proposal === null ? null : readProposal(value.proposal, plan);
  if (proposal === undefined) return undefined;
  return { reviewedLevel: reviewedLevel as number, rounds, proposal };
}

/** Tells whether a stored proposal waits for exactly a plan review decision, and none for it. */
export function reviewDecisionConsistent(
  pending: PendingDecision | null,
  review: ResearchPlanReview | null,
): boolean {
  return (pending?.kind === "plan-review") === Boolean(review?.proposal);
}

function readProposal(value: unknown, plan: ResearchPlan): PlanProposal | undefined {
  if (!isRecord(value)) return undefined;
  const add = readList(value.add, (entry) => readStep(entry, plan));
  const cancel = readList(value.cancel, (entry) => readCancel(entry, plan));
  if (
    !add ||
    !cancel ||
    add.length > addedStepRoom(plan) ||
    new Set(cancel.map((entry) => entry.branchId)).size !== cancel.length ||
    validatePlan({ ...plan, branches: [...plan.branches, ...add.map((step) => step.branch)] })
  ) {
    return undefined;
  }
  return { add, cancel };
}

/** Reads one proposed step, which may only wait for planned branches and keeps its evidence's scope. */
function readStep(value: unknown, plan: ResearchPlan): ProposedStep | undefined {
  if (!isRecord(value)) return undefined;
  const branch = readBranch(value.branch);
  const evidence = readEvidence(value.evidence);
  if (
    !branch ||
    !evidence ||
    !isText(value.reason, MAX_RESEARCH_TEXT_CHARS) ||
    typeof value.mayCarryNotes !== "boolean"
  ) {
    return undefined;
  }
  const planned = new Set(plan.branches.map((entry) => entry.branchId));
  const source = plan.branches.find((entry) => entry.branchId === evidence.branchId);
  if (
    branch.origin !== "review" ||
    branch.priority !== "optional" ||
    !branch.enabled ||
    branch.sourceScope !== source?.sourceScope ||
    !branch.handoffFrom?.includes(evidence.branchId) ||
    !branch.dependsOn.every((id) => planned.has(id))
  ) {
    return undefined;
  }
  return { branch, reason: value.reason, evidence, mayCarryNotes: value.mayCarryNotes };
}

function readEvidence(value: unknown): ProposalEvidence | undefined {
  if (
    !isRecord(value) ||
    !isResearchId(value.branchId) ||
    !isText(value.claim, MAX_BRANCH_CLAIM_CHARS) ||
    !isText(value.quote, MAX_CLAIM_QUOTE_CHARS) ||
    !isTextList(value.citationTokens, MAX_CLAIM_TOKENS, MAX_TOKEN_CHARS) ||
    !isTextList(value.sites, MAX_PROPOSAL_SITES, MAX_RESEARCH_TEXT_CHARS)
  ) {
    return undefined;
  }
  return {
    branchId: value.branchId,
    claim: value.claim,
    quote: value.quote,
    citationTokens: [...value.citationTokens],
    sites: [...value.sites],
  };
}

function readCancel(value: unknown, plan: ResearchPlan): ProposedCancel | undefined {
  if (!isRecord(value) || !isText(value.reason, MAX_RESEARCH_TEXT_CHARS)) return undefined;
  const branch = plan.branches.find((entry) => entry.branchId === value.branchId);
  return branch?.priority === "optional"
    ? { branchId: branch.branchId, reason: value.reason }
    : undefined;
}

function readList<T>(value: unknown, read: (entry: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_RESEARCH_BRANCHES) return undefined;
  const entries = value.map(read);
  return entries.includes(undefined) ? undefined : (entries as T[]);
}

function isTextList(value: unknown, maxItems: number, maxChars: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((entry) => isText(entry, maxChars))
  );
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
