import { setIcon } from "obsidian";
import type { Translate } from "@adapters/i18n";
import {
  planStages,
  type ReportFacts,
  type ResearchPlanSnapshot,
  type SnapshotBranch,
} from "@core/research/deepResearch";
import { finalNodeOf, finalTitle, type FinalNode } from "./researchPlanFinalNodes";
import { renderReportSections } from "./researchPlanFlow";
import {
  createPlanFinalRows,
  renderFinalSummary,
  renderPlanWritingRow,
} from "./researchPlanFlowRows";
import {
  createPlanBranchRow,
  createPlanStageList,
  renderPlanBranchChevron,
  renderPlanBranchTask,
} from "./researchPlanListElements";
import { renderOpenPlanTask, renderPlanMapDetailHeading } from "./researchPlanMapDetails";
import { planBranchLinks, planBranchNumbers, type PlanBranches } from "./researchPlanRelationships";
import { renderReviewRoundLists } from "./researchPlanReviewDetails";
import type { PlanViewState } from "./researchPlanViewState";

const STATUS_ICONS = {
  done: "check",
  partial: "check-circle",
  failed: "x",
  notRun: "circle",
  disabled: "minus",
} as const;

type Status = keyof typeof STATUS_ICONS;
type FinalStatus = Extract<Status, "done" | "notRun">;

interface FinalRow {
  status: FinalStatus;
  summary: string[];
}

export interface FinishedFinalRows {
  hypotheses: FinalRow | null;
  reviews: readonly FinalRow[];
  writing: FinalRow;
}

/** Picks the saved row of a final node, or undefined when the plan holds no such node. */
export function finalRowOf(
  finals: FinishedFinalRows,
  { stage, round }: Pick<FinalNode, "stage" | "round">,
): FinalRow | null | undefined {
  return stage === "review" ? finals.reviews[round! - 1] : finals[stage];
}

/** Describes a finished item's status from its saved execution and enablement. */
export function finishedBranchStatus(branch: SnapshotBranch): Status {
  if (!branch.enabled) return "disabled";
  switch (branch.state) {
    case "completed":
      return branch.partial ? "partial" : "done";
    case "failed":
    case "skipped":
    case "blocked":
      return "failed";
    default:
      return "notRun";
  }
}

function ran(branch: SnapshotBranch): boolean {
  return branch.enabled && (branch.state === "completed" || branch.state === "failed");
}

/** Returns the accessible label, marker and completion state used across the finished plan. */
export function finishedStatus(status: Status, t: Translate) {
  return {
    label: t(
      status === "disabled"
        ? "chat.deepResearch.stage.disabled"
        : `chat.deepResearch.finished.status.${status}`,
    ),
    icon: STATUS_ICONS[status],
    complete: status === "done" || status === "partial",
  };
}

function renderStatus(parent: HTMLElement, status: Status, t: Translate): void {
  const { label, icon } = finishedStatus(status, t);
  const row = parent.createSpan({ cls: `attest-research-finished__status is-${status}` });
  setIcon(row.createSpan({ attr: { "aria-hidden": "true" } }), icon);
  row.appendText(label);
}

function branchSummary(
  branch: SnapshotBranch,
  branches: PlanBranches<SnapshotBranch>,
  t: Translate,
): string {
  const added =
    branch.round === undefined
      ? []
      : [t("chat.deepResearch.finished.addedByReview", { round: branch.round })];
  if (finishedBranchStatus(branch) === "failed")
    return [...added, branch.reason ?? ""].filter(Boolean).join(" · ");
  const links = planBranchLinks(branch, branches);
  const received = links.receives.filter(
    ({ branch }) => branch.enabled && branch.state === "completed",
  );
  const passed = links.passesTo.filter(({ branch }) => ran(branch));
  const summary: string[] = added;
  if (ran(branch) && received.length) {
    summary.push(
      t("chat.deepResearch.finished.received", { numbers: planBranchNumbers(received) }),
    );
  }
  summary.push(t("chat.deepResearch.finished.sources", { count: branch.sources }));
  if (branch.enabled && branch.state === "completed" && passed.length) {
    summary.push(t("chat.deepResearch.finished.passed", { numbers: planBranchNumbers(passed) }));
  }
  return summary.join(" · ");
}

/** Derives the same final-stage facts for the list and schema details. */
export function finishedFinalRows(
  plan: ResearchPlanSnapshot,
  facts: ReportFacts,
  t: Translate,
): FinishedFinalRows {
  const { hypotheses, reportOutline, reviewRounds } = plan;
  const writing = [t("chat.deepResearch.final.sectionCount", { count: reportOutline.length })];
  if (facts.sources) {
    writing.push(t("chat.deepResearch.finished.cited", { cited: facts.sources.done }));
  }
  return {
    hypotheses: hypotheses && {
      status: hypotheses.cycles > 0 ? "done" : "notRun",
      summary: [hypothesesSummary(hypotheses, t)],
    },
    reviews: Array.from({ length: reviewRounds ?? 0 }, (_, index) => ({
      status: "done" as const,
      summary: [reviewRoundSummary(plan, index + 1, t)],
    })),
    writing: { status: facts.report ? "done" : "notRun", summary: writing },
  };
}

function reviewRoundSummary(plan: ResearchPlanSnapshot, round: number, t: Translate): string {
  const fixes = plan.branches.filter((branch) => branch.round === round).length;
  return fixes > 0
    ? t("chat.deepResearch.finished.reviewFixes", { fixes })
    : t("chat.deepResearch.finished.reviewNoFixes");
}

function hypothesesSummary(
  hypotheses: NonNullable<ResearchPlanSnapshot["hypotheses"]>,
  t: Translate,
): string {
  const { cycles, total, supported, disconfirmed } = hypotheses;
  const open = total - supported - disconfirmed;
  const parts = [t("chat.deepResearch.finished.hypotheses", { cycles, total, supported })];
  if (disconfirmed)
    parts.push(t("chat.deepResearch.finished.disconfirmed", { count: disconfirmed }));
  if (open) parts.push(t("chat.deepResearch.finished.open", { count: open }));
  return parts.join(", ");
}

/** Renders the saved stages and final results with read-only branch disclosures. */
export function renderFinishedPlanList(
  parent: HTMLElement,
  plan: ResearchPlanSnapshot,
  branches: PlanBranches<SnapshotBranch>,
  finals: FinishedFinalRows,
  state: PlanViewState,
  listId: string,
  t: Translate,
  onSelect: (branchId: string) => void,
) {
  const root = parent.createDiv({ cls: "attest-research-plan__stages" });
  const rows = planStages(plan.branches).flatMap((stage) => {
    const list = createPlanStageList(root, stage, branches, t);
    return stage.nodes.map((branch) => {
      const { branchId, expectedOutput } = branch;
      const { number } = branches.get(branchId)!;
      const id = `${listId}-task-${number}`;
      const { item, button, summary } = createPlanBranchRow(list, branch, number, id, t, onSelect);
      const description = branchSummary(branch, branches, t);
      if (description) {
        summary.createSpan({
          cls: "attest-research-finished__summary",
          text: description,
          attr: { dir: "auto" },
        });
      }
      renderStatus(button, finishedBranchStatus(branch), t);
      renderPlanBranchChevron(button);
      const task = item.createDiv({ cls: "attest-research-plan-branch__task", attr: { id } });
      renderExpectedOutput(task, expectedOutput, t);
      renderPlanBranchTask(task, branch.task, t);
      return { branchId, item, button, task };
    });
  });

  const list = createPlanFinalRows(root, t("chat.deepResearch.schema.final"));
  if (finals.hypotheses) {
    const row = list.createEl("li").createDiv({ cls: "attest-research-plan__final-row" });
    renderFinalSummary(row, { stage: "hypotheses" }, finals.hypotheses.summary, t);
    renderStatus(row, finals.hypotheses.status, t);
  }
  renderPlanWritingRow(list, plan.reportOutline, finals.writing.summary, state, listId, t, (row) =>
    renderStatus(row, finals.writing.status, t),
  );
  for (const [index, review] of finals.reviews.entries()) {
    const row = list.createEl("li").createDiv({ cls: "attest-research-plan__final-row" });
    renderFinalSummary(row, { stage: "review", round: index + 1 }, review.summary, t);
    renderStatus(row, review.status, t);
  }
  root.createDiv({
    cls: "attest-research-finished__note",
    text: t("chat.deepResearch.finished.shortened"),
  });
  const refresh = (): void => {
    for (const { branchId, item, button, task } of rows) {
      const selected = state.selected === branchId;
      item.toggleClass("attest-research-plan-branch--selected", selected);
      button.setAttribute("aria-expanded", String(selected));
      task.hidden = !selected;
    }
  };
  refresh();
  return {
    refresh,
    focusBranch: (id: string) => rows.find((row) => row.branchId === id)?.button.focus(),
  };
}

/** Shows the selected finished branch or final stage inside the shared schema panel. */
export function renderFinishedPlanDetails(
  panel: HTMLElement,
  branches: PlanBranches<SnapshotBranch>,
  finals: FinishedFinalRows,
  outline: readonly string[],
  state: PlanViewState,
  t: Translate,
  close: () => void,
  openInList: (branchId: string) => void,
): void {
  const chosen = state.selected === null ? undefined : branches.get(state.selected);
  const stage =
    typeof state.marker === "string"
      ? finalNodeOf(state.marker, {
          hypothesisCycles: finals.hypotheses ? 0 : null,
          reviewRounds: finals.reviews.length || null,
        })
      : null;
  const final = stage && finalRowOf(finals, stage);
  panel.empty();
  panel.hidden = !chosen && !final;
  if (chosen) {
    const { branch } = chosen;
    renderPlanMapDetailHeading(panel, branch.title, t, close, chosen, true);
    renderStatus(panel, finishedBranchStatus(branch), t);
    const description = branchSummary(branch, branches, t);
    if (description) panel.createDiv({ text: description, attr: { dir: "auto" } });
    renderExpectedOutput(panel, branch.expectedOutput, t);
    renderOpenPlanTask(panel, t, () => openInList(branch.branchId));
  } else if (stage && final) {
    renderPlanMapDetailHeading(panel, finalTitle(stage, t), t, close);
    renderStatus(panel, final.status, t);
    panel.createDiv({ text: final.summary.join(" · ") });
    if (stage.stage === "writing" && outline.length) {
      renderReportSections(panel.createDiv(), outline, t);
    }
    if (stage.stage === "review") {
      const titles = [...branches.values()]
        .filter(({ branch }) => branch.round === stage.round)
        .map(({ branch }) => branch.title);
      renderReviewRoundLists(panel, [], titles, t);
    }
  }
}

function renderExpectedOutput(parent: HTMLElement, output: string, t: Translate): void {
  if (output.trim()) {
    parent.createDiv({
      cls: "attest-research-finished__summary",
      text: t("chat.deepResearch.stage.gives", { output }),
      attr: { dir: "auto" },
    });
  }
}
