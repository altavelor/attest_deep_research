import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import {
  sendsIndexResultsToWeb,
  type PlanStage,
  type ResearchBranch,
  type ResearchPlan,
} from "@core/research/deepResearch";
import { renderHandoffWarning } from "./researchPlanHandoffWarning";
import {
  numberedPlanBranches,
  planBranchLinks,
  planBranchNumbers,
  type NumberedBranch,
  type PlanBranches,
} from "./researchPlanRelationships";
import type { PlanViewState } from "./researchPlanViewState";

let nextListId = 0;

interface BranchRow {
  branch: ResearchBranch;
  item: HTMLLIElement;
  button: HTMLButtonElement;
  task: HTMLElement;
}

interface StageContext {
  plan: ResearchPlan;
  branches: PlanBranches;
  listId: string;
  t: Translate;
  onSelect(branchId: string): void;
}

/** Renders the compact plan list and keeps the open row in sync with the shared selection. */
export function renderPlanStages(
  view: HTMLElement,
  plan: ResearchPlan,
  stages: readonly PlanStage<ResearchBranch>[],
  state: PlanViewState,
  t: Translate,
  onSelect: StageContext["onSelect"],
) {
  const listId = `attest-plan-list-${++nextListId}`;
  const root = view.createDiv({ cls: "attest-research-plan__stages" });
  const context = { plan, branches: numberedPlanBranches(plan), listId, t, onSelect };
  const rows = stages.flatMap((stage) => renderStage(root, stage, context));
  renderFinalRow(root, t);
  const sourceDescription = root.createSpan({
    attr: { hidden: true, id: `${listId}-source` },
    text: t("chat.deepResearch.stage.selectedSource"),
  });
  const dependentDescription = root.createSpan({
    attr: { hidden: true, id: `${listId}-dependent` },
    text: t("chat.deepResearch.stage.selectedDependent"),
  });
  const refresh = (): void => {
    const selection = state.selected;
    const sources =
      selection === null ? [] : (context.branches.get(selection)?.branch.dependsOn ?? []);
    for (const { branch, item, button, task } of rows) {
      const selected = selection === branch.branchId;
      const source = sources.includes(branch.branchId);
      const dependent = selection !== null && branch.dependsOn.includes(selection);
      item.toggleClass("attest-research-plan-branch--selected", selected);
      item.toggleClass("attest-research-plan-branch--source", source);
      item.toggleClass("attest-research-plan-branch--dependent", dependent);
      button.setAttribute("aria-expanded", String(selected));
      task.hidden = !selected;
      if (source || dependent) {
        button.setAttribute(
          "aria-describedby",
          (source ? sourceDescription : dependentDescription).id,
        );
      } else {
        button.removeAttribute("aria-describedby");
      }
    }
  };
  refresh();
  return {
    refresh,
    focusBranch(id: string) {
      rows.find(({ branch }) => branch.branchId === id)?.button.focus();
    },
  };
}

function renderStage(
  root: HTMLElement,
  stage: PlanStage<ResearchBranch>,
  context: StageContext,
): BranchRow[] {
  const { t, branches } = context;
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
  const list = section.createEl("ul", {
    cls: "attest-research-plan-stage__branches",
    attr: { role: "list" },
  });
  return stage.nodes.map((branch) => renderBranch(list, branch, context));
}

function renderBranch(
  list: HTMLElement,
  branch: ResearchBranch,
  { plan, branches, listId, t, onSelect }: StageContext,
): BranchRow {
  const { branchId } = branch;
  const number = branches.get(branchId)!.number;
  const taskId = `${listId}-task-${number}`;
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
  if (branch.expectedOutput.trim()) {
    summary.createSpan({
      cls: "attest-research-plan-branch__output",
      text: t("chat.deepResearch.stage.gives", { output: branch.expectedOutput }),
    });
  }
  const links = planBranchLinks(branch, branches);
  if (branch.enabled) renderBadges(button, links, t);
  button.createSpan({
    cls: "attest-research-plan-branch__chevron",
    attr: { "aria-hidden": "true" },
  });
  button.addEventListener("click", () => onSelect(branchId));

  renderSourceChips(item, links.receives, "handoff", t("chat.deepResearch.stage.receives"));
  renderSourceChips(item, links.waitsFor, "wait", t("chat.deepResearch.stage.waits"));
  if (sendsIndexResultsToWeb(plan, branch)) renderHandoffWarning(item, t);
  const task = item.createDiv({ cls: "attest-research-plan-branch__task", attr: { id: taskId } });
  task.createDiv({
    cls: "attest-research-plan-branch__source-label",
    text: t("chat.deepResearch.stage.task"),
  });
  task.createDiv({
    cls: "attest-research-plan-branch__task-text",
    text: branch.task,
    attr: { dir: "auto" },
  });
  return { branch, item, button, task };
}

/** Appends the tags used in the list and in the schema details. */
export function renderPlanBranchTags(el: HTMLElement, branch: ResearchBranch, t: Translate): void {
  for (const key of [
    branch.priority === "optional" ? "chat.deepResearch.card.optional" : null,
    branch.origin === "review" ? "chat.deepResearch.review.added" : null,
    branch.enabled ? null : "chat.deepResearch.stage.disabled",
  ] as const) {
    if (key) el.createSpan({ cls: "attest-research-plan-branch__tag", text: t(key) });
  }
}

function renderBadges(
  button: HTMLElement,
  { passesTo, waitedBy }: ReturnType<typeof planBranchLinks>,
  t: Translate,
): void {
  const badges = button.createSpan({ cls: "attest-research-plan-branch__badges" });
  if (passesTo.length) {
    badges.createSpan({
      cls: "attest-research-plan-branch__badge attest-research-plan-chip attest-research-plan-chip--handoff",
      text: t("chat.deepResearch.stage.resultTo", { numbers: planBranchNumbers(passesTo) }),
    });
  }
  if (waitedBy.length) {
    badges.createSpan({
      cls: "attest-research-plan-branch__badge attest-research-plan-chip attest-research-plan-chip--wait",
      text: t("chat.deepResearch.stage.waitedBy", { numbers: planBranchNumbers(waitedBy) }),
    });
  }
  if (passesTo.length === 0 && waitedBy.length === 0) {
    badges.createSpan({
      cls: "attest-research-plan-branch__badge",
      text: t("chat.deepResearch.stage.onlyReport"),
    });
  }
}

function renderSourceChips(
  item: HTMLElement,
  sources: readonly NumberedBranch[],
  kind: "handoff" | "wait",
  label: string,
): void {
  if (sources.length === 0) return;
  const row = item.createDiv({ cls: "attest-research-plan-branch__sources" });
  row.createSpan({ text: label, cls: "attest-research-plan-branch__source-label" });
  for (const { branch, number } of sources) {
    const chip = row.createSpan({
      cls: `attest-research-plan-chip attest-research-plan-chip--${kind}`,
      attr: { title: branch.title },
    });
    chip.createSpan({ cls: "attest-research-plan-chip__number", text: String(number) });
    chip.createSpan({
      cls: "attest-research-plan-chip__title",
      text: branch.title,
      attr: { dir: "auto" },
    });
  }
}

function renderFinalRow(root: HTMLElement, t: Translate): void {
  const section = root.createEl("section");
  const heading = section.createDiv({ cls: "attest-research-plan-stage__heading" });
  heading.createEl("h4", {
    cls: "attest-research-plan-stage__title",
    text: t("chat.deepResearch.stage.final"),
  });
  const row = section.createDiv({ cls: "attest-research-plan__final-row" });
  setIcon(row.createSpan({ attr: { "aria-hidden": "true" } }), "file-text");
  const text = row.createDiv();
  text.createDiv({
    cls: "attest-research-plan-branch__title",
    text: t("chat.deepResearch.stage.report"),
  });
  text.createDiv({
    cls: "attest-research-plan-branch__source-label",
    text: t("chat.deepResearch.stage.reportReceives"),
  });
}
