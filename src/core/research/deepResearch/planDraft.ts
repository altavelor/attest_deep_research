import { RESEARCH_LANGUAGE_RULE } from "./researchLanguage";
import { MAX_PLAN_LIST_ITEMS, MAX_RESEARCH_BRANCHES, presetLimits } from "./limits";
import { orderByStage } from "./planStages";
import { maxGeneratedBranches, validatePlan } from "./planValidation";
import type {
  ResearchBranch,
  ResearchPlan,
  ResearchPreset,
  ResearchRuleResult,
  ResearchSourceScope,
} from "./types";

export const MAX_PLANNED_PREDECESSORS = 3;

export interface PlanDraftContext {
  planId: string;
  preset: ResearchPreset;
  chatScope: ResearchSourceScope;
  generationsUsed: number;
}

export const MAX_PLAN_TITLE_CHARS = 200;
export const MAX_PLAN_TASK_CHARS = 2000;

export const OUTLINE_RULE = [
  "Order reportOutline by the kind of question and take its headings from the question.",
  "What happened or why: the verdict, what changed, the causes, what next.",
  "A comparison: who each option suits, a criteria table, the differences.",
  "A choice: the recommendation with its condition, the calculation, the risks.",
  "How to: the starting conditions, the steps, the checks.",
  "No heading is about the method, hypotheses or verification.",
].join(" ");

/** Builds the system prompt asking the model for a reviewable research plan as JSON. */
export function planGenerationPrompt(maxBranches: number): string {
  return [
    "You plan a multi-branch research task. Reply with one JSON object only, no prose.",
    'Shape: {"objectives": string[], "reportOutline": string[], "knownOmissions": string[],',
    '"branches": [{"title": string, "task": string, "expectedOutput": string,',
    '"priority": "required" | "optional", "objectives": number[],',
    '"sourceScope": "indexOnly" | "webOnly" | "indexAndWeb", "buildsOn": number[]}]}.',
    "Objective numbers are 1-based positions in the objectives list.",
    "List as objectives every distinct thing the question asks, including each cause, comparison and consequence it names.",
    "Assign every objective to a branch, or include the objective's text in knownOmissions.",
    "Where facts change over time, have tasks ask for the latest data and name the current year.",
    `Use between 1 and ${maxBranches} branches; tasks must be self-contained instructions.`,
    `Branches run in parallel. buildsOn lists the 1-based numbers of at most ${MAX_PLANNED_PREDECESSORS} earlier branches whose results the branch must receive: use it only when the task cannot be done without them, otherwise leave it empty.`,
    "A task may refer to the results of the branches it builds on and of no other branch.",
    "In task text, refer to another branch by its title, never by its number or position.",
    OUTLINE_RULE,
    RESEARCH_LANGUAGE_RULE,
  ].join("\n");
}

/**
 * Turns untrusted model output into a validated plan. Identifiers are host-generated, text is
 * bounded, the source scope never exceeds the chat's scope, and the limits are the preset row.
 */
export function parsePlanDraft(
  text: string,
  context: PlanDraftContext,
): ResearchRuleResult<ResearchPlan> {
  const raw = firstJsonObject(text);
  if (!raw) return { ok: false, message: "The model did not return a plan." };
  const rawObjectives = rawTexts(raw.objectives, MAX_PLAN_TASK_CHARS);
  const objectives = distinct(rawObjectives);
  const branchValues = Array.isArray(raw.branches)
    ? raw.branches.slice(0, MAX_RESEARCH_BRANCHES + 1)
    : [];
  const branches: ResearchBranch[] = [];
  for (const [index, value] of branchValues.entries()) {
    if (!isRecord(value)) return { ok: false, message: "The plan has a malformed branch." };
    const predecessors = plannedPredecessors(value.buildsOn, index);
    branches.push({
      branchId: generatedBranchId(index),
      title: boundedText(value.title, MAX_PLAN_TITLE_CHARS),
      task: boundedText(value.task, MAX_PLAN_TASK_CHARS),
      expectedOutput: boundedText(value.expectedOutput, MAX_PLAN_TASK_CHARS),
      priority: value.priority === "optional" ? "optional" : "required",
      enabled: true,
      objectives: distinct(
        positions(value.objectives, rawObjectives.length).map((at) => rawObjectives[at]!),
      ),
      sourceScope: clampScope(value.sourceScope, context.chatScope),
      dependsOn: predecessors,
      ...(predecessors.length > 0 ? { handoffFrom: predecessors } : {}),
    });
  }
  const assignedObjectives = new Set(branches.flatMap((branch) => branch.objectives));
  const plan: ResearchPlan = {
    planId: context.planId,
    revision: 1,
    objectives,
    reportOutline: textList(raw.reportOutline, MAX_PLAN_TITLE_CHARS),
    branches,
    knownOmissions: distinct([
      ...rawTexts(raw.knownOmissions, MAX_PLAN_TASK_CHARS).filter(
        (omission) => !assignedObjectives.has(omission),
      ),
      ...objectives.filter((objective) => !assignedObjectives.has(objective)),
    ]),
    preset: context.preset,
    limits: presetLimits(context.preset),
    generationsUsed: context.generationsUsed,
    approvedAt: null,
  };
  const generated = maxGeneratedBranches(context.preset);
  if (branches.length > generated) {
    return { ok: false, message: `A generated plan has at most ${generated} branches.` };
  }
  const problem = validatePlan(plan);
  return problem
    ? { ok: false, message: problem }
    : { ok: true, value: { ...plan, branches: orderByStage(branches) } };
}

/** Reads the outermost JSON object of a model reply, or returns null when it holds none. */
export function firstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function clampScope(value: unknown, chatScope: ResearchSourceScope): ResearchSourceScope {
  if (chatScope !== "indexAndWeb") return chatScope;
  return value === "indexOnly" || value === "webOnly" ? value : "indexAndWeb";
}

/** Returns the host identifier of the generated branch at a position of the model's list. */
function generatedBranchId(index: number): string {
  return `branch-${index + 1}`;
}

/**
 * Returns the earlier branches a generated branch builds on, as the model numbered them and at most
 * the bound. Only earlier positions count, so a generated plan cannot hold a dependency cycle.
 */
function plannedPredecessors(value: unknown, index: number): string[] {
  return positions(value, index).slice(0, MAX_PLANNED_PREDECESSORS).map(generatedBranchId);
}

/** Returns the zero-based positions a model named as 1-based numbers, each once and in range. */
export function positions(value: unknown, length: number): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const entry of value) {
    if (Number.isSafeInteger(entry) && entry >= 1 && entry <= length) seen.add(entry - 1);
  }
  return [...seen];
}

function rawTexts(value: unknown, max: number): string[] {
  return Array.isArray(value) ? value.map((entry) => boundedText(entry, max)) : [];
}

function distinct(items: readonly string[]): string[] {
  return [...new Set(items.filter((entry) => entry !== ""))].slice(0, MAX_PLAN_LIST_ITEMS);
}

function textList(value: unknown, max: number): string[] {
  return distinct(rawTexts(value, max));
}

function boundedText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
