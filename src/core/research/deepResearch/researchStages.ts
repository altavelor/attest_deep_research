import type { ResearchStage } from "./activity";
import { REPORT_REVIEW_LIMITS } from "./reportReview";
import type { ResearchPhase, ResearchState } from "./types";

export type ResearchStageStatus = "done" | "running" | "pending" | "skipped";

export interface ResearchStageRow {
  stage: ResearchStage;
  status: ResearchStageStatus;
}

const PHASE_ORDER: Partial<Record<ResearchPhase, number>> = {
  gathering: 0,
  discovering: 1,
  "awaiting-observation": 1,
  verifying: 2,
  synthesizing: 3,
  reviewing: 4,
  completed: 5,
};

/** Tells whether the research already holds hypotheses, which only an older run could propose. */
export function testsHypotheses(research: Pick<ResearchState, "discovery"> | null): boolean {
  return (research?.discovery?.hypotheses.length ?? 0) > 0;
}

/**
 * Lists the stages that follow the gather wave of an approved research with their status. The
 * hypothesis stage exists only when hypotheses were proposed, and the report is always written,
 * then reviewed when the preset allows a review round.
 */
export function researchStages(state: ResearchState): ResearchStageRow[] {
  const order = PHASE_ORDER[state.phase] ?? 0;
  const rows: ResearchStageRow[] = [];
  if (testsHypotheses(state)) {
    rows.push({ stage: "hypotheses", status: byOrder(order, 1) });
  }
  rows.push({ stage: "writing", status: byOrder(order, 3) });
  if (state.plan && REPORT_REVIEW_LIMITS[state.plan.preset].rounds > 0) {
    rows.push({ stage: "review", status: byOrder(order, 4) });
  }
  return rows;
}

/** Returns the 1-based number of the stage a research is in, counting finished stages. */
export function currentStageNumber(rows: readonly ResearchStageRow[]): number {
  const running = rows.findIndex((row) => row.status === "running");
  if (running >= 0) return running + 1;
  const settled = rows.filter((row) => row.status === "done" || row.status === "skipped").length;
  return Math.min(rows.length, settled + 1);
}

function byOrder(order: number, own: number): ResearchStageStatus {
  if (order > own) return "done";
  return order === own ? "running" : "pending";
}
