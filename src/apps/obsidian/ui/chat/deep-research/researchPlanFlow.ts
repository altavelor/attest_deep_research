import type { Translate } from "@adapters/i18n";
import {
  REPORT_REVIEW_LIMITS,
  addedStepRoom,
  planReviewsLeft,
  possibleCheckpoints,
  testsHypotheses,
  type ResearchPlan,
  type ResearchPlanMode,
  type ResearchState,
} from "@core/research/deepResearch";

export const PLAN_FINAL_ICONS = {
  hypotheses: "flask-conical",
  review: "list-checks",
  writing: "file-text",
} as const;
export type PlanFinalStage = keyof typeof PLAN_FINAL_ICONS;

export interface PlanFlow {
  checkpoints: readonly number[];
  reviewsLeft: number;
  itemsLeft: number;
  hypothesisCycles: number | null;
  reviewRounds: number | null;
}

/** Derives the possible checkpoints and final stages for both plan tabs. */
export function planFlow(
  plan: ResearchPlan,
  mode: ResearchPlanMode,
  research: ResearchState | null,
): PlanFlow {
  const rounds = research?.phase === "awaiting-approval" ? 0 : (research?.review?.rounds ?? 0);
  return {
    checkpoints: possibleCheckpoints(plan, mode, research),
    reviewsLeft: planReviewsLeft(plan, rounds),
    itemsLeft: addedStepRoom(plan),
    hypothesisCycles: testsHypotheses(research) ? plan.limits.researchCycles - 1 : null,
    reviewRounds: REPORT_REVIEW_LIMITS[plan.preset].rounds || null,
  };
}

export function checkpointLimits(flow: PlanFlow, t: Translate): string {
  return t("chat.deepResearch.checkpoint.left", {
    reviews: flow.reviewsLeft,
    items: flow.itemsLeft,
  });
}

export function reportReceives(flow: PlanFlow, t: Translate): string {
  return t(
    flow.hypothesisCycles === null
      ? "chat.deepResearch.final.receivesItems"
      : "chat.deepResearch.final.receivesAll",
  );
}

/** Shows the expected report sections as literal text in their planned order. */
export function renderReportSections(
  parent: HTMLElement,
  outline: readonly string[],
  t: Translate,
): void {
  if (outline.length === 0) return;
  parent.createDiv({ text: t("chat.deepResearch.final.sections") });
  const list = parent.createEl("ol");
  for (const text of outline) list.createEl("li", { text, attr: { dir: "auto" } });
}
