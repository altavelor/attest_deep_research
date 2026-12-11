import { isResearchId } from "./planValidation";
import {
  MAX_REMARK_TEXT_CHARS,
  MAX_REMARK_TITLE_CHARS,
  MAX_REPORT_DRAFT_CHARS,
  MAX_REPORT_REMARKS,
  REPORT_REVIEW_LIMITS,
} from "./reportReview";
import type { ReportRemark, ReportReviewRound, ResearchReportReview } from "./reportReviewTypes";
import type { ResearchPlan } from "./types";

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
  if (
    typeof draft !== "string" ||
    draft === "" ||
    draft.length > MAX_REPORT_DRAFT_CHARS ||
    typeof concise !== "boolean" ||
    typeof cut !== "boolean" ||
    typeof done !== "boolean" ||
    !Array.isArray(value.rounds) ||
    value.rounds.length > REPORT_REVIEW_LIMITS[plan.preset].rounds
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
  return { draft, concise, cut, rounds: rounds as ReportReviewRound[], done };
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
  const { branches } = value;
  if (remarks.includes(undefined) || !(branches === undefined || areFixBranches(branches, plan))) {
    return undefined;
  }
  return {
    remarks: remarks as ReportRemark[],
    revised: value.revised,
    ...(branches === undefined ? {} : { branches: [...branches] }),
  };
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
