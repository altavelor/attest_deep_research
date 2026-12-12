import { MAX_RESEARCH_TEXT_CHARS } from "./limits";
import { isResearchId } from "./planValidation";
import type { ResearchBranch } from "./types";

const SCOPES: readonly ResearchBranch["sourceScope"][] = ["indexOnly", "webOnly", "indexAndWeb"];
const MAX_REVIEW_ROUND = 4;

/** Reads one stored plan branch, or returns undefined when any field is malformed. */
export function readBranch(value: unknown): ResearchBranch | undefined {
  if (
    !isRecord(value) ||
    !isResearchId(value.branchId) ||
    !isText(value.title) ||
    !isText(value.task) ||
    !isText(value.expectedOutput) ||
    (value.priority !== "required" && value.priority !== "optional") ||
    typeof value.enabled !== "boolean" ||
    !Array.isArray(value.objectives) ||
    !value.objectives.every(isText) ||
    !SCOPES.includes(value.sourceScope as ResearchBranch["sourceScope"]) ||
    !isIdList(value.dependsOn) ||
    !(value.handoffFrom === undefined || isIdList(value.handoffFrom)) ||
    !(value.origin === undefined || value.origin === "review")
  ) {
    return undefined;
  }
  return {
    branchId: value.branchId,
    title: value.title,
    task: value.task,
    expectedOutput: value.expectedOutput,
    priority: value.priority,
    enabled: value.enabled,
    objectives: [...(value.objectives as string[])],
    sourceScope: value.sourceScope as ResearchBranch["sourceScope"],
    dependsOn: [...value.dependsOn],
    ...(value.handoffFrom !== undefined ? { handoffFrom: [...value.handoffFrom] } : {}),
    ...(value.origin !== undefined ? { origin: value.origin } : {}),
    ...(value.origin === "review" && isReviewRound(value.reviewRound)
      ? { reviewRound: value.reviewRound }
      : {}),
  };
}

function isReviewRound(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_REVIEW_ROUND;
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isResearchId);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_RESEARCH_TEXT_CHARS;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
