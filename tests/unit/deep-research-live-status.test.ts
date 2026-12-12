import { createTranslator } from "@adapters/i18n";
import { livePlanStatus } from "@apps/obsidian/ui/chat/deep-research/researchLiveStatus";
import type { ResearchState } from "@core/research/deepResearch";
import {
  gatheringResearch,
  reportRemark,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";

const t = createTranslator("en").t;

function liveOf(state: ResearchState) {
  return livePlanStatus(state, state.plan!, t);
}

describe("live plan status", () => {
  it("maps each execution state to its label, icon, completion and tone", () => {
    const state = gatheringResearch(
      researchPlan([researchBranch(1), researchBranch(2), researchBranch(3), researchBranch(4)]),
    );
    const states = ["completed", "running", "failed", "blocked"] as const;
    const executions = state.executions.map((execution, index) => ({
      ...execution,
      state: states[index]!,
      ...(index === 0 ? { finding: { text: "Found", citationTokens: [], partial: true } } : {}),
    }));
    const live = liveOf({ ...state, executions });
    expect(
      ["branch-1", "branch-2", "branch-3", "branch-4"].map((id) => live.branchStatus(id)),
    ).toEqual([
      { label: "Partial", icon: "check-circle", complete: true, tone: "partial" },
      { label: "Running", icon: "loader", complete: false, tone: "running" },
      { label: "Failed", icon: "x", complete: false, tone: "failed" },
      { label: "Blocked", icon: "x", complete: false, tone: "blocked" },
    ]);
  });

  it("shows a branch that has not run as waiting and a disabled branch with the disabled label", () => {
    const state = gatheringResearch(
      researchPlan([researchBranch(1), researchBranch(2, { enabled: false })]),
    );
    const live = liveOf(state);
    expect(live.branchStatus("branch-1")).toMatchObject({ label: "Waiting", tone: "waiting" });
    expect(live.branchStatus("branch-2")).toEqual({
      label: "Disabled",
      icon: "minus",
      complete: false,
    });
  });

  it("runs the writing stage only while the draft is written and takes each review round's status from the review state", () => {
    const state = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const writing = (phase: ResearchState["phase"]) =>
      liveOf({ ...state, phase }).finalStatus("writing");
    expect(writing("gathering")).toMatchObject({ label: "Waiting", tone: "waiting" });
    expect(writing("synthesizing")).toEqual({
      label: "Running",
      icon: "loader",
      complete: false,
      tone: "running",
    });
    expect(writing("reviewing")).toMatchObject({ label: "Done", complete: true });
    expect(writing("completed")).toMatchObject({ label: "Done", complete: true });

    const round = { remarks: [reportRemark(1, 1, "Two <b>dates</b>.")], revised: false };
    const review = { draft: "Draft", concise: false, cut: false, rounds: [round], done: false };
    const reviewing = liveOf({ ...state, phase: "reviewing", reportReview: review });
    expect([1, 2].map((number) => reviewing.finalStatus("review", number).tone)).toEqual([
      "running",
      "waiting",
    ]);
    expect([1, 2].map((number) => reviewing.reviewRemarks(number))).toEqual([
      ["Two <b>dates</b>."],
      [],
    ]);
    const completed = liveOf({
      ...state,
      phase: "completed",
      reportReview: { ...review, rounds: [{ ...round, revised: true }], done: true },
    });
    expect([1, 2].map((number) => completed.finalStatus("review", number))).toEqual([
      expect.objectContaining({ label: "Done", complete: true }),
      expect.objectContaining({ label: "Skipped", tone: "skipped" }),
    ]);
  });
});
