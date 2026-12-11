import { researchDepthMeta } from "./researchDepthText";
import type { Translate } from "@adapters/i18n";
import { planStages, type ResearchBranch, type ResearchPlan } from "@core/research/deepResearch";
import { markVerbatim } from "../verbatimRegion";
import { finalNodeOf } from "./researchPlanFinalNodes";
import type { PlanFlow } from "./researchPlanFlow";
import type { PlanLiveStatus } from "./researchLiveStatus";
import { renderPlanMap } from "./researchPlanMap";
import { renderPlanStages } from "./researchPlanStagesView";
import { renderPlanTabs } from "./researchPlanTabs";
import type { PlanViewState } from "./researchPlanViewState";

export { renderHandoffWarning } from "./researchPlanHandoffWarning";

let nextOmissionsId = 0;

/** Renders the read-only plan with its map, stages and known omissions. */
export function renderPlan(
  parentEl: HTMLElement,
  plan: ResearchPlan,
  flow: PlanFlow,
  state: PlanViewState,
  t: Translate,
  live?: PlanLiveStatus,
): void {
  const viewEl = parentEl.createDiv({ cls: "attest-research-plan-view" });
  markVerbatim(viewEl);
  const stages = planStages(plan.branches);
  if (!plan.branches.some((branch) => branch.branchId === state.selected)) {
    state.selected = null;
  }
  if (typeof state.marker === "number" && !flow.checkpoints.includes(state.marker)) {
    state.marker = null;
  }
  if (typeof state.marker === "string" && !finalNodeOf(state.marker, flow)) {
    state.marker = null;
  }
  renderPlanHeader(viewEl, plan, t, stages.length);
  const tabs = renderPlanTabs(viewEl, state, t);
  const selectBranch = (branchId: string): void => {
    state.selected = state.selected === branchId ? null : branchId;
    state.marker = null;
    refresh();
  };
  const list = renderPlanStages(tabs.list, plan, stages, flow, state, t, selectBranch);
  const refreshMap = renderPlanMap(
    tabs.schema,
    plan,
    flow,
    state,
    t,
    {
      selectBranch,
      selectMarker(marker) {
        state.selected = null;
        state.marker = state.marker === marker ? null : marker;
        refresh();
      },
      clear() {
        state.selected = null;
        state.marker = null;
        refresh();
      },
      openInList(branchId) {
        tabs.show("list");
        list.focusBranch(branchId);
      },
    },
    live,
  );
  const refresh = (): void => {
    refreshMap();
    list.refresh();
  };
  renderOmissions(viewEl, plan.knownOmissions, state, t);
}

function renderPlanHeader(
  cardEl: HTMLElement,
  plan: ResearchPlan,
  t: Translate,
  stageCount: number,
): void {
  const headerEl = cardEl.createDiv({ cls: "attest-research-plan__header" });
  headerEl.createEl("h3", {
    cls: "attest-research-card__title",
    text: t("chat.deepResearch.card.title"),
  });
  headerEl.createDiv({
    cls: "attest-research-card__meta",
    text: t("chat.deepResearch.stage.meta", {
      items: plan.branches.length,
      stages: stageCount,
      depth: researchDepthMeta(t, plan.preset),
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
