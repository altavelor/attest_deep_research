import { closedTaskPart } from "./branchTask";
import { singleLinePromptText } from "./promptText";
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
const PART_SEPARATOR = "\n\n";

/**
 * Builds a bounded gather task from the branch and its redacted research question. The new context
 * can shorten objective text, and any space left after the objectives holds the expected output.
 */
export function branchBriefText(branch: ResearchBranch, question: string): string {
  const [questionExcerpt] = fitEscapedTexts(
    [singleLinePromptText(question).trim()],
    MAX_BRIEF_QUESTION_CHARS,
  );
  const questionLine = `${BRIEF_QUESTION_PREFIX}${questionExcerpt}`;
  const task = isFilled(branch.task) ? closedTaskPart(branch.task) : "";
  const lead = joinClosed(
    [task, questionLine, BRIEF_FRESHNESS_RULE].filter(isFilled),
    PART_SEPARATOR,
  );
  const objectives = fittedObjectives(
    branch.objectives.filter(isFilled),
    MAX_BRANCH_BRIEF_CHARS - (task === "" ? 0 : task.length + PART_SEPARATOR.length),
    MAX_BRANCH_BRIEF_CHARS - lead.length - PART_SEPARATOR.length,
  );
  const brief = [lead, objectives].filter(isFilled).join(PART_SEPARATOR);
  const closed = closedTaskPart(brief);
  const remaining =
    MAX_BRANCH_BRIEF_CHARS -
    closed.length -
    PART_SEPARATOR.length -
    BRIEF_EXPECTED_OUTPUT_PREFIX.length;
  const expected = branch.expectedOutput
    .slice(0, Math.max(0, remaining))
    .replace(/[\uD800-\uDBFF]$/u, "");
  return isFilled(expected)
    ? `${closed}${PART_SEPARATOR}${BRIEF_EXPECTED_OUTPUT_PREFIX}${expected}`
    : brief.slice(0, MAX_BRANCH_BRIEF_CHARS);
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

/** Preserves the objectives that fit beside the task, excerpting them if context takes their room. */
function fittedObjectives(
  objectives: readonly string[],
  taskRoom: number,
  contextRoom: number,
): string {
  if (objectives.length === 0) return "";
  let listed = objectives.length;
  const render = (texts: readonly string[]) => objectivesBlock(texts, objectives.length - listed);
  while (listed > 0 && render(objectives.slice(0, listed)).length > taskRoom) listed -= 1;
  const selected = objectives.slice(0, listed);
  const whole = render(selected);
  if (whole.length <= contextRoom) return whole;
  const frame = render(selected.map(() => "")).length;
  return render(
    fitEscapedTexts(selected.map(closedTaskPart), contextRoom - frame, { markCuts: true }),
  );
}

/** Builds the objectives block with the listed objectives and the count of the others. */
function objectivesBlock(objectives: readonly string[], omitted: number): string {
  const lines = objectives.map((objective) => `- ${objective}`);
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
