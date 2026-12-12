import { REPORT_REVIEW_LIMITS } from "./limits";
import type { ResearchStageStatus } from "./researchStages";
import type { ResearchState } from "./types";

/**
 * Gives the status of each review round the preset allows. A round is running while the reviewer is
 * asked, its fixes run or its revision is written, done once it is stored, and skipped when the
 * review ended or the research completed without it. Before the review phase every round waits.
 */
export function reviewRoundStatuses(state: ResearchState): ResearchStageStatus[] {
  const allowed = state.plan ? REPORT_REVIEW_LIMITS[state.plan.preset].rounds : 0;
  const rounds = Array.from({ length: allowed }, (_, index) => index + 1);
  const review = state.reportReview;
  const held = review?.rounds.length ?? 0;
  if (state.phase === "completed" || (state.phase === "reviewing" && review?.done)) {
    const asked = Math.max(held, review?.asked ?? 0);
    return rounds.map((round) => (round <= asked ? "done" : "skipped"));
  }
  if (state.phase !== "reviewing" || !review) return rounds.map(() => "pending");
  const current = review.rounds.at(-1)?.revised === false ? held : held + 1;
  return rounds.map((round) => {
    if (round < current) return "done";
    return round === current ? "running" : "pending";
  });
}
