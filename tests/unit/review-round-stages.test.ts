import {
  reviewRoundStatuses,
  type ReportReviewRound,
  type ResearchPhase,
  type ResearchState,
} from "@core/research/deepResearch";
import { collectedResearch } from "../support/deepResearch";

const revised: ReportReviewRound = { remarks: [], revised: true };
const unrevised: ReportReviewRound = { remarks: [], revised: false };

function researchAt(
  phase: ResearchPhase,
  rounds: readonly ReportReviewRound[] | null,
  done = false,
  preset: "balanced" | "conservative" = "balanced",
): ResearchState {
  const state = collectedResearch(preset);
  return {
    ...state,
    phase,
    reportReview: rounds && { draft: "Draft", concise: false, cut: false, rounds, done },
  };
}

describe("review round statuses", () => {
  it("waits for every round before the review phase, with no review state, and has none without rounds", () => {
    expect(reviewRoundStatuses(researchAt("synthesizing", null))).toEqual(["pending", "pending"]);
    expect(reviewRoundStatuses(researchAt("synthesizing", [revised]))).toEqual([
      "pending",
      "pending",
    ]);
    expect(reviewRoundStatuses(researchAt("reviewing", null))).toEqual(["pending", "pending"]);
    expect(reviewRoundStatuses(researchAt("reviewing", [], false, "conservative"))).toEqual([]);
    expect(reviewRoundStatuses({ ...researchAt("reviewing", []), plan: null })).toEqual([]);
  });

  it("runs the round in progress: the reviewer being asked, its fixes and revision, then the next round", () => {
    const statuses = (rounds: readonly ReportReviewRound[]) =>
      reviewRoundStatuses(researchAt("reviewing", rounds));
    expect(statuses([])).toEqual(["running", "pending"]);
    expect(statuses([unrevised])).toEqual(["running", "pending"]);
    expect(statuses([revised])).toEqual(["done", "running"]);
    expect(statuses([revised, unrevised])).toEqual(["done", "running"]);
    expect(statuses([revised, revised])).toEqual(["done", "done"]);
  });

  it("skips the rounds not held once the review is done or the research completed", () => {
    expect(reviewRoundStatuses(researchAt("reviewing", [revised], true))).toEqual([
      "done",
      "skipped",
    ]);
    expect(reviewRoundStatuses(researchAt("reviewing", [], true))).toEqual(["skipped", "skipped"]);
    const empty = researchAt("reviewing", [], true);
    const asked = { ...empty.reportReview!, asked: 1 };
    expect(reviewRoundStatuses({ ...empty, reportReview: asked })).toEqual(["done", "skipped"]);
    expect(reviewRoundStatuses({ ...empty, phase: "completed", reportReview: asked })).toEqual([
      "done",
      "skipped",
    ]);
    expect(reviewRoundStatuses(researchAt("completed", null))).toEqual(["skipped", "skipped"]);
    expect(reviewRoundStatuses(researchAt("completed", [unrevised]))).toEqual(["done", "skipped"]);
  });
});
