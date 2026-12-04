import type { Translate } from "@adapters/i18n";
import type { PlanStage } from "@core/research/deepResearch";
import type { PlanBranches, PlanBranchNode } from "./researchPlanRelationships";

/** Creates the shared stage heading and item list. */
export function createPlanStageList<Branch extends PlanBranchNode>(
  root: HTMLElement,
  stage: PlanStage<Branch>,
  branches: PlanBranches<Branch>,
  t: Translate,
): HTMLUListElement {
  const section = root.createEl("section", { cls: "attest-research-plan-stage" });
  const heading = section.createDiv({ cls: "attest-research-plan-stage__heading" });
  heading.createEl("h4", {
    cls: "attest-research-plan-stage__title",
    text: t("chat.deepResearch.stage.title", { number: stage.level + 1 }),
  });
  const subtitle = stage.after.length
    ? t("chat.deepResearch.stage.after", {
        numbers: stage.after.map((id) => branches.get(id)?.number).join(", "),
      })
    : stage.level === 0 && stage.nodes.filter((branch) => branch.enabled).length > 1
      ? t("chat.deepResearch.stage.parallel")
      : "";
  if (subtitle) {
    heading.createSpan({ cls: "attest-research-plan-stage__subtitle", text: subtitle });
  }
  return section.createEl("ul", {
    cls: "attest-research-plan-stage__branches",
    attr: { role: "list" },
  });
}

/** Creates a numbered branch disclosure with a literal title and its tags. */
export function createPlanBranchRow(
  list: HTMLElement,
  branch: PlanBranchNode,
  number: number,
  taskId: string,
  t: Translate,
  onSelect: (branchId: string) => void,
) {
  const item = list.createEl("li", { cls: "attest-research-plan-branch" });
  item.toggleClass("attest-research-plan-branch--disabled", !branch.enabled);
  const button = item.createEl("button", {
    cls: "attest-research-plan-branch__select",
    attr: { type: "button", "aria-controls": taskId },
  });
  button.createSpan({ cls: "attest-research-plan-branch__number", text: String(number) });
  const summary = button.createSpan({ cls: "attest-research-plan-branch__summary" });
  const heading = summary.createSpan({ cls: "attest-research-plan-branch__heading" });
  heading.createSpan({
    cls: "attest-research-plan-branch__title",
    text: branch.title,
    attr: { dir: "auto" },
  });
  renderPlanBranchTags(heading, branch, t);
  button.addEventListener("click", () => onSelect(branch.branchId));
  return { item, button, summary };
}

/** Appends the shared task disclosure indicator. */
export function renderPlanBranchChevron(button: HTMLElement): void {
  button.createSpan({
    cls: "attest-research-plan-branch__chevron",
    attr: { "aria-hidden": "true" },
  });
}

/** Appends the task label and renders the stored task literally. */
export function renderPlanBranchTask(task: HTMLElement, text: string, t: Translate): void {
  task.createDiv({
    cls: "attest-research-plan-branch__source-label",
    text: t("chat.deepResearch.stage.task"),
  });
  task.createDiv({
    cls: "attest-research-plan-branch__task-text",
    text,
    attr: { dir: "auto" },
  });
}

/** Appends the tags used in the list and in the schema details. */
export function renderPlanBranchTags(el: HTMLElement, branch: PlanBranchNode, t: Translate): void {
  for (const key of [
    branch.priority === "optional" ? "chat.deepResearch.card.optional" : null,
    branch.origin === "review" ? "chat.deepResearch.review.added" : null,
    branch.enabled ? null : "chat.deepResearch.stage.disabled",
  ] as const) {
    if (key) el.createSpan({ cls: "attest-research-plan-branch__tag", text: t(key) });
  }
}
