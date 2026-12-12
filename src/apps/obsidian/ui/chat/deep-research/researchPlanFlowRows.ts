import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import {
  checkpointLimits,
  PLAN_FINAL_ICONS,
  renderReportSections,
  reportReceives,
  type PlanFlow,
} from "./researchPlanFlow";
import { finalTitle, type FinalNode } from "./researchPlanFinalNodes";
import type { PlanViewState } from "./researchPlanViewState";

/** Shows the possibility of reviewing the plan after this stage. */
export function renderCheckpointRow(
  root: HTMLElement,
  level: number,
  lastStage: number | undefined,
  flow: PlanFlow,
  t: Translate,
): void {
  const index = flow.checkpoints.indexOf(level);
  if (index < 0) return;
  const row = root.createDiv({ cls: "attest-research-plan-checkpoint" });
  setIcon(row.createSpan({ attr: { "aria-hidden": "true" } }), "diamond");
  const summary = row.createDiv();
  summary.createEl("strong", { text: t("chat.deepResearch.checkpoint.title") });
  const timing = t(
    level === lastStage
      ? "chat.deepResearch.checkpoint.afterLast"
      : "chat.deepResearch.checkpoint.after",
    { number: level + 1 },
  );
  summary.appendText(` · ${timing}`);
  if (index === 0) summary.createDiv({ text: t("chat.deepResearch.checkpoint.explain") });
  if (index === flow.checkpoints.length - 1) {
    root.createDiv({
      cls: "attest-research-plan-checkpoint__limits",
      text: checkpointLimits(flow, t),
    });
  }
}

/** Renders the final stages and an outline disclosure independent of the open branch. */
export function renderFinalRows(
  root: HTMLElement,
  outline: readonly string[],
  flow: PlanFlow,
  state: PlanViewState,
  listId: string,
  t: Translate,
): void {
  const list = createPlanFinalRows(root, t("chat.deepResearch.stage.final"));
  if (flow.hypothesisCycles !== null) {
    const row = list.createEl("li").createDiv({ cls: "attest-research-plan__final-row" });
    renderFinalSummary(
      row,
      { stage: "hypotheses" },
      [
        t("chat.deepResearch.final.hypothesesWhat"),
        t("chat.deepResearch.final.hypothesesCycles", { cycles: flow.hypothesisCycles }),
        t("chat.deepResearch.final.hypothesesMay"),
      ],
      t,
    );
  }

  renderPlanWritingRow(
    list,
    outline,
    [reportReceives(flow, t), t("chat.deepResearch.final.sectionCount", { count: outline.length })],
    state,
    listId,
    t,
  );
}

/** Creates the shared final-stage heading and list. */
export function createPlanFinalRows(root: HTMLElement, title: string): HTMLUListElement {
  const section = root.createEl("section", { cls: "attest-research-plan__final" });
  const heading = section.createDiv({ cls: "attest-research-plan-stage__heading" });
  heading.createEl("h4", {
    cls: "attest-research-plan-stage__title",
    text: title,
  });
  const list = section.createEl("ul", {
    cls: "attest-research-plan__final-rows",
    attr: { role: "list" },
  });
  return list;
}

/** Renders a report writing row with its outline disclosure and optional status. */
export function renderPlanWritingRow(
  list: HTMLElement,
  outline: readonly string[],
  description: string[],
  state: PlanViewState,
  listId: string,
  t: Translate,
  renderStatus?: (row: HTMLElement) => void,
): void {
  const writing = list.createEl("li");
  if (outline.length === 0) {
    const row = writing.createDiv({ cls: "attest-research-plan__final-row" });
    renderFinalSummary(row, { stage: "writing" }, description, t);
    renderStatus?.(row);
    return;
  }
  const id = `${listId}-sections`;
  const toggle = writing.createEl("button", {
    cls: "attest-research-plan__final-row attest-research-plan__sections-toggle",
    attr: { type: "button", "aria-controls": id },
  });
  renderFinalSummary(toggle, { stage: "writing" }, description, t);
  renderStatus?.(toggle);
  toggle.createSpan({
    cls: "attest-research-plan-branch__chevron",
    attr: { "aria-hidden": "true" },
  });
  const sections = writing.createDiv({ cls: "attest-research-plan__sections", attr: { id } });
  renderReportSections(sections, outline, t);
  const update = (): void => {
    sections.hidden = !state.sectionsOpen;
    toggle.setAttribute("aria-expanded", String(state.sectionsOpen));
  };
  toggle.addEventListener("click", () => {
    state.sectionsOpen = !state.sectionsOpen;
    update();
  });
  update();
}

/** Shows the name, icon and summary for a final stage. */
export function renderFinalSummary(
  row: HTMLElement,
  node: Pick<FinalNode, "stage" | "round">,
  description: string[],
  t: Translate,
): void {
  const icon = row.createSpan({
    cls: "attest-research-plan__final-icon",
    attr: { "aria-hidden": "true" },
  });
  setIcon(icon, PLAN_FINAL_ICONS[node.stage]);
  const summary = row.createSpan({ cls: "attest-research-plan__final-summary" });
  summary.createSpan({
    cls: "attest-research-plan-branch__title",
    text: finalTitle(node, t),
  });
  summary.createSpan({
    cls: "attest-research-plan-branch__source-label",
    text: description.join(" · "),
  });
}
