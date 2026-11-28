import { DeepResearchTurnRecorder } from "@application/use-cases/research/deep-research/DeepResearchTurnRecorder";
import type { BranchRunner } from "@application/use-cases/research/deep-research/branchRunner";
import type { ResearchExecutionContext } from "@application/use-cases/research/strategies/ResearchStrategy";
import { deepResearchTurnDiagnostics } from "@core/research/deepResearch";
import { gatheringResearch, researchBranch, researchPlan } from "../support/deepResearch";

describe("deep research turn diagnostics", () => {
  it("names the session a running work uses and no session for a finished work without a reference", () => {
    const start = gatheringResearch(
      researchPlan([researchBranch(1), researchBranch(2)], "balanced"),
    );
    const [first, second] = start.executions;
    const after = {
      ...start,
      sessionByBranch: { "branch-1": "session-new", "branch-2": "session-2" },
      executions: [
        { ...first!, path: "sub-agent" as const, state: "running" as const },
        {
          ...second!,
          path: "sub-agent" as const,
          state: "completed" as const,
          finding: { text: "F", citationTokens: [], partial: false },
        },
      ],
    };

    const works = deepResearchTurnDiagnostics({
      turnKind: "continue",
      before: start,
      after,
      runs: new Map(),
    }).works;

    expect(works.map((work) => work.runner)).toEqual([
      "sub-agent session-new",
      "sub-agent unknown",
    ]);
  });

  it("maps branch dependencies, at most ten of at most 64 characters each", () => {
    const long = "d".repeat(65);
    const ids = Array.from({ length: 11 }, (_, index) => `dep-${index}`);
    const state = gatheringResearch(
      researchPlan([
        researchBranch(1, { dependsOn: [long, ...ids.slice(1)] }),
        researchBranch(2, { dependsOn: ["d".repeat(64)] }),
        researchBranch(3),
      ]),
    );

    const branches = deepResearchTurnDiagnostics({
      turnKind: "start",
      before: null,
      after: state,
      runs: new Map(),
    }).plan!.branches;

    expect(branches[0]!.dependsOn).toEqual([`${"d".repeat(63)}…`, ...ids.slice(1, 10)]);
    expect(branches[1]!.dependsOn).toEqual(["d".repeat(64)]);
    expect(branches[2]).not.toHaveProperty("dependsOn");
  });

  it("records the clock times and the bounded session and run ids of an attempt, failed or not", async () => {
    const state = gatheringResearch(researchPlan([researchBranch(1), researchBranch(2)]));
    const ticks = [0, 5, 20, 30].map((seconds) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)));
    const recorder = new DeepResearchTurnRecorder(
      { request: { question: "Q" }, question: "Q", searchMode: "none" } as ResearchExecutionContext,
      { read: () => ({ status: "ready", active: null }), commit: async () => undefined } as never,
      { name: "model", toolCapabilities: {} as never },
      () => ticks.shift()!,
    );
    const runner = (fail: boolean): BranchRunner => ({
      path: "sub-agent",
      run: async () => {
        if (fail) throw new Error("boom");
        return { text: "F", citationTokens: [], partial: false };
      },
      runRef: () => ({ sessionId: "s".repeat(81), runId: "r".repeat(80), resultRevision: 1 }),
    });
    const attempt = (index: number, fail: boolean) => {
      const execution = state.executions[index]!;
      const allocation = { ...execution, attempt: 1, modelRounds: 1, searches: 1 };
      return recorder
        .observeRunner(runner(fail))
        .run(
          { ...execution, cycle: 0, kind: "gather", task: "t" },
          allocation,
          new AbortController().signal,
        )
        .catch(() => undefined);
    };
    await attempt(0, false);
    await attempt(1, true);
    await recorder
      .observePort({
        read: () => ({ status: "ready", active: null }) as never,
        commit: async () => undefined,
      })
      .commit(state, null);

    const runs = recorder.diagnostics().deepResearch!.works.map((work) => work.runs[0]!);

    expect(runs.map((run) => [run.startedAt, run.endedAt])).toEqual([
      ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:05.000Z"],
      ["2026-01-01T00:00:20.000Z", "2026-01-01T00:00:30.000Z"],
    ]);
    expect(runs[0]).toMatchObject({ sessionId: `${"s".repeat(79)}…`, runId: "r".repeat(80) });
    expect(runs[1]).toMatchObject({ error: "boom", sessionId: `${"s".repeat(79)}…` });
  });
});
