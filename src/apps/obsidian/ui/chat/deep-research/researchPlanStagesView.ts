import type { Translate } from "@adapters/i18n";
import {
  sendsIndexResultsToWeb,
  type PlanStage,
  type ResearchBranch,
  type ResearchPlan,
} from "@core/research/deepResearch";
import { renderHandoffWarning } from "./researchPlanHandoffWarning";
import { observePlanTasks, renderPlanTask, type PlanTask } from "./researchPlanTask";
import type { PlanViewState } from "./researchPlanViewState";

let nextRelationshipId = 0;

interface NumberedBranch {
  branch: ResearchBranch;
  number: number;
}

interface BranchCard {
  branch: ResearchBranch;
  itemEl: HTMLLIElement;
  button: HTMLButtonElement;
  task: PlanTask;
}

interface StageContext {
  plan: ResearchPlan;
  byId: ReadonlyMap<string, NumberedBranch>;
  state: PlanViewState;
  t: Translate;
  onSelect(branchId: string): void;
}

/** Renders the stage list and returns a function to reflect the shared branch selection. */
export function renderPlanStages(
  viewEl: HTMLElement,
  plan: ResearchPlan,
  stages: readonly PlanStage<ResearchBranch>[],
  state: PlanViewState,
  t: Translate,
  onSelect: StageContext["onSelect"],
): () => void {
  const stagesEl = viewEl.createDiv({ cls: "attest-research-plan__stages" });
  const byId = new Map(
    plan.branches.map((branch, index) => [branch.branchId, { branch, number: index + 1 }]),
  );
  const context: StageContext = { plan, byId, state, t, onSelect };
  const cards = stages.flatMap((stage) => renderStage(stagesEl, stage, context));
  renderLegend(stagesEl, plan, t);
  const relationshipId = ++nextRelationshipId;
  const sourceDescription = stagesEl.createSpan({
    attr: { hidden: true, id: `attest-plan-source-${relationshipId}` },
    text: t("chat.deepResearch.stage.selectedSource"),
  });
  const dependentDescription = stagesEl.createSpan({
    attr: { hidden: true, id: `attest-plan-dependent-${relationshipId}` },
    text: t("chat.deepResearch.stage.selectedDependent"),
  });
  observePlanTasks(
    stagesEl,
    cards.map((card) => card.task),
  );
  const refresh = (): void => {
    const selected = state.selected;
    const sources = selected === null ? [] : (byId.get(selected)?.branch.dependsOn ?? []);
    for (const { branch, itemEl, button } of cards) {
      const active = branch.branchId === selected;
      const source = sources.includes(branch.branchId);
      const dependent = selected !== null && branch.dependsOn.includes(selected);
      itemEl.toggleClass("attest-research-plan-branch--selected", active);
      itemEl.toggleClass("attest-research-plan-branch--source", source);
      itemEl.toggleClass("attest-research-plan-branch--dependent", dependent);
      itemEl.toggleClass(
        "attest-research-plan-branch--dimmed",
        selected !== null && !active && !source && !dependent,
      );
      button.setAttribute("aria-pressed", String(active));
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
  return refresh;
}

function renderStage(
  stagesEl: HTMLElement,
  stage: PlanStage<ResearchBranch>,
  context: StageContext,
): BranchCard[] {
  const { t, byId } = context;
  const stageEl = stagesEl.createEl("section", { cls: "attest-research-plan-stage" });
  const heading = stageEl.createDiv({ cls: "attest-research-plan-stage__heading" });
  heading.createEl("h4", {
    cls: "attest-research-plan-stage__title",
    text: t("chat.deepResearch.stage.title", { number: stage.level + 1 }),
  });
  const subtitle = stage.after.length
    ? t("chat.deepResearch.stage.after", {
        numbers: stage.after.map((id) => byId.get(id)?.number).join(", "),
      })
    : stage.level === 0 && stage.nodes.filter((branch) => branch.enabled).length > 1
      ? t("chat.deepResearch.stage.parallel")
      : "";
  if (subtitle) {
    heading.createSpan({ cls: "attest-research-plan-stage__subtitle", text: subtitle });
  }
  const grid = stageEl.createEl("ul", {
    cls: "attest-research-plan-stage__branches",
    attr: { role: "list" },
  });
  return stage.nodes.map((branch) => renderBranch(grid, branch, context));
}

function renderBranch(
  grid: HTMLElement,
  branch: ResearchBranch,
  { plan, byId, state, t, onSelect }: StageContext,
): BranchCard {
  const { branchId } = branch;
  const number = String(byId.get(branchId)!.number);
  const itemEl = grid.createEl("li", { cls: "attest-research-plan-branch" });
  itemEl.toggleClass("attest-research-plan-branch--disabled", !branch.enabled);
  const button = itemEl.createEl("button", {
    cls: "attest-research-plan-branch__select",
    attr: { type: "button", "aria-label": `${number} ${branch.title}` },
  });
  button.createSpan({
    cls: "attest-research-plan-branch__number",
    text: number,
  });
  button.createSpan({
    cls: "attest-research-plan-branch__title",
    text: branch.title,
    attr: { dir: "auto" },
  });
  button.addEventListener("click", () => onSelect(branchId));
  const tags = [
    branch.priority === "optional" ? t("chat.deepResearch.card.optional") : "",
    branch.origin === "review" ? t("chat.deepResearch.review.added") : "",
    branch.enabled ? "" : t("chat.deepResearch.stage.disabled"),
  ].filter(Boolean);
  if (tags.length) {
    const tagsEl = itemEl.createDiv({ cls: "attest-research-plan-branch__tags" });
    for (const tag of tags)
      tagsEl.createSpan({ cls: "attest-research-plan-branch__tag", text: tag });
  }
  const handoff = branch.handoffFrom ?? [];
  renderSourceChips(itemEl, handoff, byId, "handoff", t("chat.deepResearch.stage.receives"));
  renderSourceChips(itemEl, waitSources(branch), byId, "wait", t("chat.deepResearch.stage.waits"));
  const task = renderPlanTask(itemEl, branch, state.openTasks, t);
  const receivers = plan.branches.filter((entry) => entry.handoffFrom?.includes(branchId));
  if (receivers.length) {
    itemEl.createDiv({
      cls: "attest-research-plan-branch__destinations",
      text: t("chat.deepResearch.stage.destinations", {
        numbers: receivers.map((entry) => byId.get(entry.branchId)?.number).join(", "),
      }),
    });
  }
  if (sendsIndexResultsToWeb(plan, branch)) renderHandoffWarning(itemEl, t);
  return { branch, itemEl, button, task };
}

function renderSourceChips(
  itemEl: HTMLElement,
  ids: readonly string[],
  byId: ReadonlyMap<string, NumberedBranch>,
  kind: "handoff" | "wait",
  label: string,
): void {
  if (ids.length === 0) return;
  const row = itemEl.createDiv({ cls: "attest-research-plan-branch__sources" });
  row.createSpan({ text: label, cls: "attest-research-plan-branch__source-label" });
  for (const id of new Set(ids)) {
    const source = byId.get(id);
    if (!source) continue;
    const chip = row.createSpan({
      cls: `attest-research-plan-chip attest-research-plan-chip--${kind}`,
      attr: { title: source.branch.title },
    });
    chip.createSpan({ cls: "attest-research-plan-chip__number", text: String(source.number) });
    chip.appendText(" ");
    chip.createSpan({
      cls: "attest-research-plan-chip__title",
      text: source.branch.title,
      attr: { dir: "auto" },
    });
  }
}

function renderLegend(stagesEl: HTMLElement, plan: ResearchPlan, t: Translate): void {
  if (!plan.branches.some((branch) => branch.dependsOn.length > 0)) return;
  const legend = stagesEl.createDiv({ cls: "attest-research-plan__legend" });
  legend.createSpan({
    cls: "attest-research-plan__legend-item",
    text: t("chat.deepResearch.stage.legendHandoff"),
  });
  if (plan.branches.some((branch) => waitSources(branch).length > 0)) {
    legend.createSpan({
      cls: "attest-research-plan__legend-item attest-research-plan__legend-item--wait",
      text: t("chat.deepResearch.stage.legendWait"),
    });
  }
}

function waitSources(branch: ResearchBranch): readonly string[] {
  return branch.dependsOn.filter((id) => !branch.handoffFrom?.includes(id));
}
