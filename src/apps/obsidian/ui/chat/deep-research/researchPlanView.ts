import type { Translate } from "@adapters/i18n";
import { planStages, type ResearchBranch, type ResearchPlan } from "@core/research/deepResearch";
import { markVerbatim } from "../verbatimRegion";
import type { ResearchCardContext } from "./researchCardContext";
import { renderPlanMap } from "./researchPlanMap";
import { renderPlanStages } from "./researchPlanStagesView";
import { planViewState, type PlanViewState } from "./researchPlanViewState";

export { renderHandoffWarning } from "./researchPlanHandoffWarning";

export const DISABLED_BRANCH = "attest-research-card__branch--disabled";
let nextOmissionsId = 0;

/** Renders the read-only plan with its map, stages and known omissions. */
export function renderPlan(
  parentEl: HTMLElement,
  plan: ResearchPlan,
  context: ResearchCardContext,
  researchId: string,
  cardEl = parentEl,
): void {
  const { t } = context;
  const viewEl = parentEl.createDiv({ cls: "attest-research-plan-view" });
  markVerbatim(viewEl);
  const stages = planStages(plan.branches);
  const state = planViewState(context.planViews, researchId);
  if (!plan.branches.some((branch) => branch.branchId === state.selected)) {
    state.selected = null;
  }
  renderPlanHeader(viewEl, plan, t, stages.length);
  const onSelect = (branchId: string): void => {
    state.selected = state.selected === branchId ? null : branchId;
    refreshMap?.();
    refreshStages();
  };
  const refreshMap =
    stages.length >= 2 ? renderPlanMap(viewEl, cardEl, plan, state, t, onSelect) : null;
  const refreshStages = renderPlanStages(viewEl, plan, stages, state, t, onSelect);
  renderOmissions(viewEl, plan.knownOmissions, state, t);
}

/** Renders the plan title and revision, with the item and stage counts in the read-only view. */
export function renderPlanHeader(
  cardEl: HTMLElement,
  plan: ResearchPlan,
  t: Translate,
  stageCount?: number,
): void {
  const headerEl =
    stageCount === undefined ? cardEl : cardEl.createDiv({ cls: "attest-research-plan__header" });
  headerEl.createEl(stageCount === undefined ? "div" : "h3", {
    cls: "attest-research-card__title",
    text: t("chat.deepResearch.card.title"),
  });
  headerEl.createDiv({
    cls: "attest-research-card__meta",
    text:
      stageCount === undefined
        ? t("chat.deepResearch.card.meta", { revision: plan.revision })
        : t("chat.deepResearch.stage.meta", {
            items: plan.branches.length,
            stages: stageCount,
            revision: plan.revision,
          }),
  });
}

function renderOmissions(
  viewEl: HTMLElement,
  omissions: readonly string[],
  state: PlanViewState,
  t: Translate,
): void {
  if (omissions.length === 0) return;
  const sectionEl = viewEl.createDiv({ cls: "attest-research-plan__omissions" });
  const id = `attest-plan-omissions-${++nextOmissionsId}`;
  const button = sectionEl.createEl("button", {
    cls: "attest-research-plan__omissions-toggle",
    attr: { type: "button", "aria-controls": id },
  });
  button.createSpan({
    cls: "attest-research-plan__omissions-chevron",
    attr: { "aria-hidden": "true" },
  });
  button.createSpan({
    text: t("chat.deepResearch.stage.omissions", { count: omissions.length }),
  });
  const list = sectionEl.createEl("ul", {
    cls: "attest-research-card__omissions",
    attr: { id },
  });
  for (const text of omissions) list.createEl("li", { text, attr: { dir: "auto" } });
  const update = (): void => {
    list.hidden = !state.omissionsOpen;
    button.setAttribute("aria-expanded", String(state.omissionsOpen));
  };
  update();
  button.addEventListener("click", () => {
    state.omissionsOpen = !state.omissionsOpen;
    update();
  });
}

/** Describes the branches a branch receives results from, or returns an empty string for none. */
export function handoffNote(plan: ResearchPlan, branch: ResearchBranch, t: Translate): string {
  if (!branch.handoffFrom?.length) return "";
  return t("chat.deepResearch.card.receives", {
    branches: branchTitles(plan, branch.handoffFrom),
  });
}

/** Joins the titles of the given plan branches, keeping an identifier the plan does not know. */
export function branchTitles(plan: ResearchPlan, branchIds: readonly string[]): string {
  const titles = new Map(plan.branches.map((entry) => [entry.branchId, entry.title]));
  return branchIds.map((id) => titles.get(id) ?? id).join(", ");
}

/** Returns the list-item class of a branch, struck through when it is disabled. */
export function branchClass(enabled: boolean): string {
  return `attest-research-card__branch${enabled ? "" : ` ${DISABLED_BRANCH}`}`;
}
