import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import { sendsIndexResultsToWeb, type ResearchPlan } from "@core/research/deepResearch";
import {
  checkpointLimits,
  renderReportSections,
  reportReceives,
  type PlanFlow,
} from "./researchPlanFlow";
import { renderHandoffWarning } from "./researchPlanHandoffWarning";
import { renderPlanBranchTags } from "./researchPlanListElements";
import {
  planBranchLinks,
  planBranchNumbers,
  type NumberedBranch,
  type PlanBranchNode,
  type PlanBranches,
} from "./researchPlanRelationships";
import type { PlanViewState } from "./researchPlanViewState";

interface DetailsActions {
  close(): void;
  openInList(branchId: string): void;
}

/** Updates the details panel for the selected branch, checkpoint or final stage. */
export function showPlanMapDetails(
  panel: HTMLElement,
  plan: ResearchPlan,
  branches: PlanBranches,
  flow: PlanFlow,
  state: PlanViewState,
  t: Translate,
  actions: DetailsActions,
): void {
  const chosen = state.selected === null ? undefined : branches.get(state.selected);
  const { marker } = state;
  panel.empty();
  panel.hidden = !chosen && marker === null;
  if (!chosen && marker === null) return;

  const title =
    chosen?.branch.title ??
    (typeof marker === "number"
      ? t("chat.deepResearch.checkpoint.label", { number: marker + 1 })
      : t(`chat.deepResearch.final.${marker!}`));
  renderPlanMapDetailHeading(panel, title, t, actions.close, chosen, chosen?.branch.enabled);

  if (chosen) {
    renderBranchDetails(panel, plan, branches, chosen, t);
    renderOpenPlanTask(panel, t, () => actions.openInList(chosen.branch.branchId));
  } else if (typeof marker === "number") {
    panel.createDiv({ text: t("chat.deepResearch.checkpoint.explain") });
    panel.createDiv({ text: checkpointLimits(flow, t) });
  } else if (marker === "hypotheses") {
    panel.createDiv({ text: t("chat.deepResearch.final.hypothesesWhat") });
    panel.createDiv({
      text: t("chat.deepResearch.final.hypothesesCycles", { cycles: flow.hypothesisCycles! }),
    });
    panel.createDiv({ text: t("chat.deepResearch.final.hypothesesMay") });
  } else if (marker === "review") {
    panel.createDiv({
      text: t("chat.deepResearch.final.reviewRounds", { rounds: flow.reviewRounds! }),
    });
  } else {
    panel.createDiv({ text: reportReceives(flow, t) });
    if (plan.reportOutline.length) {
      renderReportSections(panel.createDiv(), plan.reportOutline, t);
    }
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

/** Appends the title, tags and close control to a selected node's detail region. */
export function renderPlanMapDetailHeading(
  panel: HTMLElement,
  title: string,
  t: Translate,
  onClose: () => void,
  chosen?: NumberedBranch<PlanBranchNode>,
  showTags = false,
): void {
  panel.setAttribute("aria-label", title);
  const header = panel.createDiv({ cls: "attest-research-plan-map__details-heading" });
  if (chosen) {
    header.createSpan({ cls: "attest-research-plan-branch__number", text: String(chosen.number) });
  }
  header.createEl("h4", { text: title, attr: { dir: "auto" } });
  if (chosen && showTags) renderPlanBranchTags(header, chosen.branch, t);
  const close = header.createEl("button", {
    cls: "attest-research-plan-map__close",
    attr: { type: "button", "aria-label": t("chat.deepResearch.schema.close") },
  });
  setIcon(close, "x");
  close.addEventListener("click", onClose);
}

/** Appends the action that opens the selected branch in the list. */
export function renderOpenPlanTask(panel: HTMLElement, t: Translate, onOpen: () => void): void {
  const open = panel.createEl("button", {
    cls: "attest-research-plan-map__open-task",
    text: t("chat.deepResearch.schema.openTask"),
    attr: { type: "button" },
  });
  open.addEventListener("click", onOpen);
}
