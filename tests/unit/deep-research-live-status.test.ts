import { createTranslator } from "@adapters/i18n";
import { livePlanStatus } from "@apps/obsidian/ui/chat/deep-research/researchLiveStatus";
import type { ResearchState } from "@core/research/deepResearch";
import { gatheringResearch, researchBranch, researchPlan } from "../support/deepResearch";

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

  it("runs the writing stage from the draft until the report is published and the review stage only while reviewing", () => {
    const state = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    expect(
      (["synthesizing", "reviewing", "completed"] as const).map(
        (phase) => liveOf({ ...state, phase }).finalStatus("review").tone,
      ),
    ).toEqual(["waiting", "running", "done"]);
    expect(liveOf(state).finalStatus("writing")).toMatchObject({
      label: "Waiting",
      tone: "waiting",
    });
    const writing = liveOf({ ...state, phase: "synthesizing" }).finalStatus("writing");
    expect(writing).toEqual({ label: "Running", icon: "loader", complete: false, tone: "running" });
    expect(liveOf({ ...state, phase: "reviewing" }).finalStatus("writing")).toEqual(writing);
    expect(liveOf({ ...state, phase: "completed" }).finalStatus("writing")).toMatchObject({
      label: "Done",
      complete: true,
    });
  });
});
