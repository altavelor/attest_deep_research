import { closedTaskPart } from "./branchTask";
import { fitEscapedTexts } from "./taskBudget";
import type { ResearchBranch } from "./types";

export const MAX_BRANCH_BRIEF_CHARS = 8_000;
export const MAX_BRIEF_QUESTION_CHARS = 1_000;
export const MAX_GAP_TEXT_CHARS = 600;

export const BRIEF_QUESTION_PREFIX = "Part of the research question: ";
export const BRIEF_FRESHNESS_RULE =
  "Prefer the newest data and state the year of every figure. When the newest you find is more than two years old, search once more naming the current year, and say if nothing newer exists.";
export const BRIEF_OBJECTIVES_HEADING = "Objectives this branch serves:";
export const BRIEF_EXPECTED_OUTPUT_PREFIX = "Expected output: ";
export const DEPENDENCY_GAP_OPENING =
  "These branches this one builds on did not complete, so their results are missing: ";

const GAP_SUFFIX = ". Say what stays unknown because of that.";
const GAP_SEPARATOR = ", ";

/**
 * Returns the gather task with the research question, freshness rule, objectives and expected
 * output. Objectives are listed in order while the brief stays within its bound and the rest are
 * counted as omitted, after which the end of the brief is cut at the bound.
 */
export function branchBriefText(branch: ResearchBranch, question: string): string {
  const questionExcerpt = question.trim().replace(/\s+/gu, " ").slice(0, MAX_BRIEF_QUESTION_CHARS);
  const questionLine = `${BRIEF_QUESTION_PREFIX}${questionExcerpt}`;
  const objectives = branch.objectives.filter(isFilled);
  const expected = isFilled(branch.expectedOutput)
    ? `${BRIEF_EXPECTED_OUTPUT_PREFIX}${branch.expectedOutput}`
    : "";
  const compose = (listed: number): string =>
    joinClosed(
      [
        branch.task,
        questionLine,
        BRIEF_FRESHNESS_RULE,
        objectivesBlock(objectives, listed),
        expected,
      ].filter(isFilled),
      "\n\n",
    );
  let listed = objectives.length;
  while (listed > 0 && compose(listed).length > MAX_BRANCH_BRIEF_CHARS) listed -= 1;
  return compose(listed).slice(0, MAX_BRANCH_BRIEF_CHARS);
}

/**
 * Tells a branch agent which branches it builds on did not complete, or returns an empty string for
 * none. The titles, which the caller has already redacted, are put on one line, escaped and cut so
 * that the whole text stays within its bound.
 */
export function dependencyGapText(titles: readonly string[]): string {
  if (titles.length === 0) return "";
  const frame =
    DEPENDENCY_GAP_OPENING.length + GAP_SUFFIX.length + GAP_SEPARATOR.length * (titles.length - 1);
  const lines = titles.map((title) => title.replace(/\s+/gu, " "));
  const fitted = fitEscapedTexts(lines, MAX_GAP_TEXT_CHARS - frame);
  return `${DEPENDENCY_GAP_OPENING}${fitted.join(GAP_SEPARATOR)}${GAP_SUFFIX}`;
}

/** Builds the objectives block with the first `listed` objectives and the count of the others. */
function objectivesBlock(objectives: readonly string[], listed: number): string {
  if (objectives.length === 0) return "";
  const lines = objectives.slice(0, listed).map((objective) => `- ${objective}`);
  const omitted = objectives.length - listed;
  if (omitted > 0) lines.push(`(${omitted} more objectives omitted)`);
  return `${BRIEF_OBJECTIVES_HEADING}\n${joinClosed(lines, "\n")}`;
}

/** Joins task parts, closing every part that another one follows. */
function joinClosed(parts: readonly string[], separator: string): string {
  return parts
    .map((part, index) => (index < parts.length - 1 ? closedTaskPart(part) : part))
    .join(separator);
}

function isFilled(text: string): boolean {
  return text.trim() !== "";
}
