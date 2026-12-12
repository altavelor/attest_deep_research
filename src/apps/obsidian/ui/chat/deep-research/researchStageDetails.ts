import { setIcon } from "obsidian";

import type { Translate } from "@adapters/i18n";
import {
  REPORT_REVIEW_LIMITS,
  writingSections,
  type ResearchActivity,
  type ResearchPlan,
  type ResearchReportReview,
  type ResearchStageRow,
  type ResearchState,
} from "@core/research/deepResearch";
import { markVerbatim } from "../verbatimRegion";
import type { ResearchCardContext } from "./researchCardContext";
import { researchStepText } from "./researchActivityText";
import { renderHypotheses } from "./researchDiscoveryCard";

/**
 * Renders the details of one stage after the gather wave: what the running turn does right now,
 * then the stage's own content: the hypotheses with their tests, the report sections written so
 * far, or the review round of the report.
 */
export function renderStageBody(
  bodyEl: HTMLElement,
  state: ResearchState,
  plan: ResearchPlan,
  row: ResearchStageRow,
  activity: ResearchActivity | null,
  context: ResearchCardContext,
): void {
  if (activity) renderNow(bodyEl, researchStepText(activity.step, context.t));
  if (row.stage === "hypotheses" && row.status !== "pending" && state.discovery) {
    renderHypotheses(bodyEl, state.discovery, context, row.status === "done");
  }
  if (row.stage === "writing" && row.status === "running") {
    renderWriting(bodyEl, plan, activity);
  }
  if (row.stage === "review" && row.status === "running" && state.reportReview) {
    renderReview(bodyEl, state.reportReview, plan, activity === null, context.t);
  }
}

/**
 * Lists the problems being fixed while the draft is revised. Without a live step it also names the
 * review round the stored research stopped in.
 */
function renderReview(
  bodyEl: HTMLElement,
  review: ResearchReportReview,
  plan: ResearchPlan,
  stored: boolean,
  t: Translate,
): void {
  const last = review.rounds.at(-1);
  const revising = last && !last.revised ? last : null;
  if (stored) {
    const { rounds } = REPORT_REVIEW_LIMITS[plan.preset];
    const round = Math.min(rounds, review.rounds.length + (revising ? 0 : 1));
    bodyEl.createDiv({
      cls: "attest-research-stage__sub",
      text: t("chat.deepResearch.progress.step.reviewing", { round, rounds }),
    });
  }
  if (!revising) return;
  const listEl = bodyEl.createEl("ul", { cls: "attest-research-stage__items" });
  markVerbatim(listEl);
  for (const { problem } of revising.remarks) {
    listEl.createEl("li", { cls: "attest-research-stage__item" }).createSpan({
      cls: "attest-research-stage__item-text",
      text: problem,
      attr: { dir: "auto" },
    });
  }
}

function renderNow(bodyEl: HTMLElement, text: string): void {
  const nowEl = bodyEl.createDiv({ cls: "attest-research-stage__now" });
  nowEl.createSpan({ cls: "attest-research-stage__pulse", attr: { "aria-hidden": "true" } });
  nowEl.appendText(text);
}

function renderWriting(
  bodyEl: HTMLElement,
  plan: ResearchPlan,
  activity: ResearchActivity | null,
): void {
  const step = activity?.step.kind === "writing" ? activity.step : null;
  const listEl = bodyEl.createEl("ul", { cls: "attest-research-stage__items" });
  for (const section of writingSections(plan.reportOutline, step?.headings ?? [])) {
    const itemEl = listEl.createEl("li", {
      cls: `attest-research-stage__item is-${section.status}`,
    });
    const markerEl = itemEl.createSpan({
      cls: "attest-research-stage__item-marker",
      attr: { "aria-hidden": "true" },
    });
    if (section.status === "current" && step) {
      markerEl.createSpan({ cls: "attest-research-stage__pulse" });
    } else {
      setIcon(markerEl, section.status === "done" ? "check" : "circle");
    }
    itemEl.createSpan({ cls: "attest-research-stage__item-text", text: section.title });
  }
  if (listEl.childElementCount === 0) listEl.remove();
}
