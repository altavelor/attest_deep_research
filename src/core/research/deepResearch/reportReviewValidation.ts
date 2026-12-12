import { readBranch } from "./branchValidation";
import { isResearchId, validatePlan } from "./planValidation";
import {
  MAX_REMARK_TEXT_CHARS,
  MAX_REMARK_TITLE_CHARS,
  MAX_REPORT_DRAFT_CHARS,
  MAX_REPORT_REMARKS,
  REPORT_REVIEW_LIMITS,
} from "./reportReview";
import type {
  ProposedFix,
  ReportRemark,
  ReportReviewRound,
  ResearchReportReview,
} from "./reportReviewTypes";
import type { PendingDecision, ResearchPlan } from "./types";

/**
 * Reads the stored report review of an approved plan; a state without one reads as null. Returns
 * undefined when a field is out of its bound, there is no approved plan, the rounds exceed what
 * the preset allows, an unfinished round precedes the last one, or two remarks share an identifier.
 */
export function readReportReview(
  value: unknown,
  plan: ResearchPlan | null,
): ResearchReportReview | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || !plan?.approvedAt) return undefined;
  const { draft, concise, cut, done } = value;
  const limit = REPORT_REVIEW_LIMITS[plan.preset].rounds;
  if (
    typeof draft !== "string" ||
    draft === "" ||
    draft.length > MAX_REPORT_DRAFT_CHARS ||
    typeof concise !== "boolean" ||
    typeof cut !== "boolean" ||
    typeof done !== "boolean" ||
    !Array.isArray(value.rounds) ||
    value.rounds.length > limit
  ) {
    return undefined;
  }
  const rounds = value.rounds.map((round) => readRound(round, plan));
  const ids = rounds.flatMap((round) => round?.remarks.map((remark) => remark.remarkId) ?? []);
  if (
    rounds.some((round) => round === undefined) ||
    new Set(ids).size !== ids.length ||
    rounds.slice(0, -1).some((round) => !round!.revised)
  ) {
    return undefined;
  }
  const { asked } = value;
  const readAsked = Number.isInteger(asked) && (asked as number) <= limit ? (asked as number) : 0;
  return {
    draft,
    concise,
    cut,
    rounds: rounds as ReportReviewRound[],
    ...(readAsked > 0 ? { asked: readAsked } : {}),
    done,
  };
}

function readRound(value: unknown, plan: ResearchPlan): ReportReviewRound | undefined {
  if (
    !isRecord(value) ||
    typeof value.revised !== "boolean" ||
    !Array.isArray(value.remarks) ||
    value.remarks.length > MAX_REPORT_REMARKS
  ) {
    return undefined;
  }
  const remarks = value.remarks.map(readRemark);
  const { revised, branches, declined } = value;
  if (
    remarks.includes(undefined) ||
    !(branches === undefined || areFixBranches(branches, plan)) ||
    !(declined === undefined || declined === true)
  ) {
    return undefined;
  }
  const read = remarks as ReportRemark[];
  const proposal = value.proposal === undefined ? null : readProposal(value.proposal, plan, read);
  if (proposal === undefined || (proposal && (revised || branches !== undefined))) {
    return undefined;
  }
  return {
    remarks: read,
    revised,
    ...(branches === undefined ? {} : { branches: [...branches] }),
    ...(proposal ? { proposal } : {}),
    ...(declined ? { declined } : {}),
  };
}

/** Tells whether the last round holds proposed fixes exactly when a report review decision waits. */
export function reportDecisionConsistent(
  pending: PendingDecision | null,
  review: ResearchReportReview | null,
): boolean {
  return (pending?.kind === "report-review") === Boolean(review?.rounds.at(-1)?.proposal);
}

/**
 * Reads the fixes a round waits to have approved. Returns undefined when there are none or more
 * than a round may add, one of them is malformed, or the plan with all their branches is invalid.
 */
function readProposal(
  value: unknown,
  plan: ResearchPlan,
  remarks: readonly ReportRemark[],
): ProposedFix[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > REPORT_REVIEW_LIMITS[plan.preset].fixBranches
  ) {
    return undefined;
  }
  const fixes = value.map((entry) => readFix(entry, plan, remarks));
  if (fixes.includes(undefined)) return undefined;
  const proposal = fixes as ProposedFix[];
  const branches = [...plan.branches, ...proposal.map((fix) => fix.branch)];
  return validatePlan({ ...plan, branches }) === null ? proposal : undefined;
}

/**
 * Reads one proposed fix of a research remark. Its branch must be an optional, enabled review branch
 * that waits only for branches the plan already holds and searches the same sources as they do. It
 * holds no expected output, which the user is not shown, and no title longer than a remark's.
 */
function readFix(
  value: unknown,
  plan: ResearchPlan,
  remarks: readonly ReportRemark[],
): ProposedFix | undefined {
  if (!isRecord(value)) return undefined;
  const { remarkId, needsApproval } = value;
  const remark = remarks.find((entry) => entry.remarkId === remarkId);
  const branch = readBranch(value.branch);
  if (
    typeof needsApproval !== "boolean" ||
    remark?.needs !== "research" ||
    branch?.origin !== "review" ||
    branch.priority !== "optional" ||
    !branch.enabled ||
    branch.expectedOutput !== "" ||
    branch.title.length > MAX_REMARK_TITLE_CHARS ||
    branch.dependsOn.length === 0 ||
    !branch.dependsOn.every((id) =>
      plan.branches.some((held) => held.branchId === id && held.sourceScope === branch.sourceScope),
    )
  ) {
    return undefined;
  }
  return { remarkId: remark.remarkId, branch, needsApproval };
}

/** Tells whether a value lists, within the preset's cap per round, branches a review added to the plan. */
function areFixBranches(value: unknown, plan: ResearchPlan): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= REPORT_REVIEW_LIMITS[plan.preset].fixBranches &&
    value.every((id) =>
      plan.branches.some((branch) => branch.branchId === id && branch.origin === "review"),
    )
  );
}

function readRemark(value: unknown): ReportRemark | undefined {
  if (!isRecord(value)) return undefined;
  const { remarkId, section, quote, problem, needs, title, task } = value;
  if (
    !isResearchId(remarkId) ||
    !Number.isSafeInteger(section) ||
    (section as number) < 1 ||
    !(quote === null || isText(quote, MAX_REMARK_TEXT_CHARS)) ||
    !isText(problem, MAX_REMARK_TEXT_CHARS) ||
    problem === "" ||
    (needs !== "rewrite" && needs !== "research") ||
    !isText(title, MAX_REMARK_TITLE_CHARS) ||
    !isText(task, MAX_REMARK_TEXT_CHARS) ||
    (needs === "research" && (title === "" || task === ""))
  ) {
    return undefined;
  }
  return { remarkId, section: section as number, quote, problem, needs, title, task };
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
