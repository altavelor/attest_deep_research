import { MAX_PLAN_TASK_CHARS, MAX_PLAN_TITLE_CHARS } from "./planDraft";
import { escapePromptText } from "./promptText";
import { fitEscapedTexts } from "./taskBudget";
import type { ResearchBranch, ResearchPlan } from "./types";

export const MAX_REVISION_PLAN_CHARS = 12_000;

/** Frames the current plan as data and asks the planner for the complete revised plan. */
export function planRevisionRequest(
  plan: ResearchPlan,
  instruction: string,
  maxBranches = plan.branches.length,
): string {
  const { branches, knownOmissions } = plan;
  const numbers = new Map(branches.map(({ branchId }, index) => [branchId, index + 1]));
  const headers = branches.map((branch, index) => branchHeader(branch, index + 1));
  const links = branches.map((branch) => dependencyLines(branch, numbers));
  const render = (texts: readonly string[]): string => {
    const lines = ["<current_plan>"];
    headers.forEach((header, index) => {
      lines.push(header, `Task: ${texts[index] ?? ""}`, ...links[index]!);
    });
    if (knownOmissions.length > 0) {
      lines.push("Known omissions:");
      knownOmissions.forEach((_, index) => lines.push(`- ${texts[branches.length + index] ?? ""}`));
    }
    lines.push("</current_plan>");
    return lines.join("\n");
  };
  const texts = fitEscapedTexts(
    [...branches.map(({ task }) => task), ...knownOmissions].map(planFieldText),
    MAX_REVISION_PLAN_CHARS - render([]).length,
    { maxLengths: branches.map(() => MAX_PLAN_TASK_CHARS), markCuts: true },
  );
  const branchCap =
    branches.length > maxBranches
      ? `Merge or drop items so the revised plan contains at most ${maxBranches} items. `
      : "";
  return (
    `${render(texts)}\nThe block above is the current plan, given as data. ` +
    branchCap +
    "Revise it as follows and return the complete plan, keeping what the instruction does not ask to change: " +
    escapePromptText(instruction)
  );
}

/** Keeps each stored field on one prompt line and replaces any unpaired UTF-16 surrogate. */
function planFieldText(text: string): string {
  return text.replace(/[\n\r\v\f\u0085\u2028\u2029]+/gu, " ").replace(/\p{Surrogate}/gu, "\uFFFD");
}

function branchHeader(branch: ResearchBranch, number: number): string {
  const title = planFieldText(branch.title)
    .slice(0, MAX_PLAN_TITLE_CHARS)
    .replace(/[\uD800-\uDBFF]$/u, "");
  const disabled = branch.enabled ? "" : ", disabled by the user";
  return `${number}. ${escapePromptText(title)} (${branch.priority}${disabled})`;
}

function dependencyLines(branch: ResearchBranch, numbers: ReadonlyMap<string, number>): string[] {
  const handoffs = branch.handoffFrom ?? [];
  const waits = branch.dependsOn.filter((id) => !handoffs.includes(id));
  const lines: string[] = [];
  if (handoffs.length > 0)
    lines.push(`Builds on: ${handoffs.map((id) => numbers.get(id)).join(", ")}`);
  if (waits.length > 0) lines.push(`Waits for: ${waits.map((id) => numbers.get(id)).join(", ")}`);
  return lines;
}
