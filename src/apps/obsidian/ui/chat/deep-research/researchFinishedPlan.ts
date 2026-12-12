import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import type { ReportFacts, ResearchPlanSnapshot } from "@core/research/deepResearch";
import { markVerbatim } from "../verbatimRegion";
import { finalNodeOf } from "./researchPlanFinalNodes";
import {
  finalRowOf,
  finishedBranchStatus,
  finishedFinalRows,
  finishedStatus,
  renderFinishedPlanDetails,
  renderFinishedPlanList,
} from "./researchFinishedPlanRows";
import { renderPlanMapWithDetails, type MapActions } from "./researchPlanMap";
import { numberedPlanBranches } from "./researchPlanRelationships";
import { researchDepthMeta } from "./researchDepthText";
import { renderPlanTabs } from "./researchPlanTabs";
import type { PlanViewState } from "./researchPlanViewState";

let nextFinishedPlanId = 0;

/** Adds the finished plan disclosure below the report's actions. */
export function renderFinishedResearchPlan(
  parent: HTMLElement,
  plan: ResearchPlanSnapshot,
  facts: ReportFacts,
  state: PlanViewState,
  t: Translate,
): void {
  const id = `attest-finished-plan-${++nextFinishedPlanId}`;
  const section = parent.createDiv({ cls: "attest-research-finished" });
  const toggle = section.createEl("button", {
    cls: "attest-research-finished__toggle",
    attr: { type: "button", "aria-controls": id },
  });
  const chevron = toggle.createSpan({
    cls: "attest-research-finished__chevron",
    attr: { "aria-hidden": "true" },
  });
  setIcon(chevron, "chevron-down");
  toggle.createEl("strong", { text: t("chat.deepResearch.finished.title") });
  const details = [t("chat.deepResearch.finished.items", { items: plan.branches.length })];
  const added = plan.branches.filter(({ origin }) => origin === "review").length;
  if (added > 0) details.push(t("chat.deepResearch.finished.added", { added }));
  details.push(researchDepthMeta(t, plan.preset));
  toggle.createSpan({ cls: "attest-research-finished__note", text: details.join(" · ") });
  const view = section.createDiv({ cls: "attest-research-plan-view", attr: { id } });
  markVerbatim(view);

  const refresh = (): void => {
    toggle.setAttribute("aria-expanded", String(state.planOpen));
    view.hidden = !state.planOpen;
    if (state.planOpen && view.childElementCount === 0)
      renderFinishedTabs(view, plan, facts, state, id, t);
  };
  toggle.addEventListener("click", () => {
    state.planOpen = !state.planOpen;
    refresh();
  });
  refresh();
}

function renderFinishedTabs(
  view: HTMLElement,
  plan: ResearchPlanSnapshot,
  facts: ReportFacts,
  state: PlanViewState,
  id: string,
  t: Translate,
): void {
  const branches = numberedPlanBranches(plan);
  if (state.selected !== null && !branches.has(state.selected)) state.selected = null;
  const flow = {
    hypothesisCycles: plan.hypotheses?.cycles ?? null,
    reviewRounds: plan.reviewRounds ?? null,
  };
  if (
    typeof state.marker === "number" ||
    (state.marker !== null && !finalNodeOf(state.marker, flow))
  ) {
    state.marker = null;
  }
  const tabs = renderPlanTabs(view, state, t, t("chat.deepResearch.finished.viewOnly"));
  const finals = finishedFinalRows(plan, facts, t);
  const actions: MapActions = {
    selectBranch(branchId) {
      state.selected = state.selected === branchId ? null : branchId;
      state.marker = null;
      refresh();
    },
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
  };
  const list = renderFinishedPlanList(
    tabs.list,
    plan,
    branches,
    finals,
    state,
    id,
    t,
    actions.selectBranch,
  );
  const completed = new Set(
    plan.branches
      .filter((branch) => branch.enabled && branch.state === "completed")
      .map(({ branchId }) => branchId),
  );
  const refreshMap = renderPlanMapWithDetails(
    tabs.schema,
    {
      ...plan,
      branches: plan.branches.map((branch) =>
        branch.round === undefined ? branch : { ...branch, reviewRound: branch.round },
      ),
    },
    { checkpoints: [], ...flow },
    state,
    t,
    actions,
    {
      completed,
      branchStatus: (branchId) =>
        finishedStatus(finishedBranchStatus(branches.get(branchId)!.branch), t),
      finalStatus: (stage, round) =>
        finishedStatus(finalRowOf(finals, { stage, round: round! })!.status, t),
      renderDetails(panel, close) {
        renderFinishedPlanDetails(
          panel,
          branches,
          finals,
          plan.reportOutline,
          state,
          t,
          close,
          actions.openInList,
        );
      },
    },
  );
  const refresh = (): void => {
    refreshMap();
    list.refresh();
  };
}
