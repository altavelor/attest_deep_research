import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { sendsIndexResultsToWeb, type ResearchPlan } from "@core/research/deepResearch";
import { renderHandoffWarning } from "./researchPlanHandoffWarning";
import { renderPlanBranchTags } from "./researchPlanStagesView";
import {
  planBranchLinks,
  planBranchNumbers,
  type NumberedBranch,
  type PlanBranches,
} from "./researchPlanRelationships";
import type { PlanViewState } from "./researchPlanViewState";

interface DetailsActions {
  close(): void;
  openInList(branchId: string): void;
}

/** Updates the details panel for the selected branch or report. */
export function showPlanMapDetails(
  panel: HTMLElement,
  plan: ResearchPlan,
  branches: PlanBranches,
  state: PlanViewState,
  t: Translate,
  actions: DetailsActions,
): void {
  const chosen = state.selected === null ? undefined : branches.get(state.selected);
  panel.empty();
  panel.hidden = !chosen && !state.reportSelected;
  if (panel.hidden) return;

  const title = chosen?.branch.title ?? t("chat.deepResearch.stage.report");
  panel.setAttribute("aria-label", title);
  const header = panel.createDiv({ cls: "attest-research-plan-map__details-heading" });
  if (chosen) {
    header.createSpan({ cls: "attest-research-plan-branch__number", text: String(chosen.number) });
  }
  header.createEl("h4", { text: title, attr: { dir: "auto" } });
  if (chosen?.branch.enabled) renderPlanBranchTags(header, chosen.branch, t);
  const close = header.createEl("button", {
    cls: "attest-research-plan-map__close",
    attr: { type: "button", "aria-label": t("chat.deepResearch.schema.close") },
  });
  setIcon(close, "x");
  close.addEventListener("click", actions.close);

  if (chosen) {
    renderBranchDetails(panel, plan, branches, chosen, t);
    const open = panel.createEl("button", {
      cls: "attest-research-plan-map__open-task",
      text: t("chat.deepResearch.schema.openTask"),
      attr: { type: "button" },
    });
    open.addEventListener("click", () => actions.openInList(chosen.branch.branchId));
  } else {
    const enabled = [...branches.values()].filter(({ branch }) => branch.enabled);
    panel.createDiv({
      text: t("chat.deepResearch.schema.reportFrom", { numbers: planBranchNumbers(enabled) }),
    });
    panel.createDiv({ text: t("chat.deepResearch.schema.reportStart") });
    panel.createDiv({ text: t("chat.deepResearch.schema.reportGives") });
  }
}

function renderBranchDetails(
  panel: HTMLElement,
  plan: ResearchPlan,
  branches: PlanBranches,
  { branch }: NumberedBranch,
  t: Translate,
): void {
  if (!branch.enabled) {
    panel.createDiv({ text: t("chat.deepResearch.stage.disabled") });
    return;
  }
  const { receives, waitsFor, passesTo, waitedBy } = planBranchLinks(branch, branches);
  const append = (
    key: "receives" | "waits" | "passes" | "waitedBy",
    items: readonly NumberedBranch[],
  ): void => {
    if (items.length) {
      panel.createDiv({
        text: t(`chat.deepResearch.schema.${key}`, { numbers: planBranchNumbers(items) }),
      });
    }
  };
  append("receives", receives);
  append("waits", waitsFor);
  append("passes", passesTo);
  if (passesTo.length === 0) panel.createDiv({ text: t("chat.deepResearch.schema.passesReport") });
  append("waitedBy", waitedBy);
  if (branch.expectedOutput.trim()) {
    panel.createDiv({
      text: t("chat.deepResearch.stage.gives", { output: branch.expectedOutput }),
    });
  }
  if (sendsIndexResultsToWeb(plan, branch)) renderHandoffWarning(panel, t);
}
