import {
  DeepResearchTurnRecorder,
  withTurnDiagnostics,
} from "@application/use-cases/research/deep-research/DeepResearchTurnRecorder";
import type { BranchRunner } from "@application/use-cases/research/deep-research/branchRunner";
import type { ResearchExecutionContext } from "@application/use-cases/research/strategies/ResearchStrategy";
import { deepResearchTurnDiagnostics } from "@core/research/deepResearch";
import type { ReviewCallDiagnostic } from "@core/diagnostics";
import type { ReportReviewRound, ResearchReportReview } from "@core/research/deepResearch";
import {
  finishedReport,
  gatheringResearch,
  reportRemark,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";

const call = (round: number): ReviewCallDiagnostic => ({
  kind: "review",
  round,
  outcome: "ok",
  inputChars: 10,
  outputChars: 5,
});

function reviewOf(rounds: ReportReviewRound[], draft = "## A\n\ntext"): ResearchReportReview {
  return { draft, concise: false, cut: false, rounds, done: true };
}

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

  it("counts the unread sources of a stored finding and records none for a finding without the list", () => {
    const start = gatheringResearch(researchPlan([researchBranch(1), researchBranch(2)]));
    const finding = { text: "F", citationTokens: [], partial: false };
    const after = {
      ...start,
      executions: [
        {
          ...start.executions[0]!,
          finding: {
            ...finding,
            unreadSources: ["a", "b", "c"],
            citedUnreadSources: 2,
            unreadCitedTokens: ["t1", "t2"],
          },
        },
        { ...start.executions[1]!, finding },
      ],
    };
    const counted = {
      ...after,
      executions: [
        {
          ...after.executions[0]!,
          finding: { ...after.executions[0]!.finding!, unreadSourceCount: 31 },
        },
        after.executions[1]!,
      ],
    };

    const works = deepResearchTurnDiagnostics({
      turnKind: "continue",
      before: start,
      after,
      runs: new Map(),
    }).works;
    const real = deepResearchTurnDiagnostics({
      turnKind: "continue",
      before: start,
      after: counted,
      runs: new Map(),
    }).works;

    expect(real[0]!.unreadSources).toBe(31);
    expect(works[0]!.unreadSources).toBe(3);
    expect(works[1]!.unreadSources).toBe(0);
    expect(works[0]!.citedUnreadSources).toBe(2);
    expect(works[1]).not.toHaveProperty("citedUnreadSources");
    expect(works[0]!.citedUnreadTokens).toBe(2);
    expect(works[1]).not.toHaveProperty("citedUnreadTokens");
  });

  it("copies the report stats and the verification counts, reducing the uncovered objectives to their number and bounding the unquoted branches", () => {
    const start = gatheringResearch(researchPlan([researchBranch(1)]));
    const uncited = Array.from({ length: 11 }, (_, index) => ({
      branchId: `b${index}`,
      title: index === 0 ? "t".repeat(201) : `T${index}`,
    }));
    const report = {
      ...finishedReport("md"),
      stats: {
        sourcesFound: 12,
        sourcesCited: 5,
        documentsOpened: 7,
        removedCitations: 2,
        uncitedBranches: uncited,
      },
      verification: {
        supported: 4,
        conflicted: 1,
        unsupported: 2,
        unresolved: 3,
        uncoveredObjectives: ["one", "two"],
        coveredObjectives: 6,
      },
    };
    const diagnose = (state: typeof start) =>
      deepResearchTurnDiagnostics({
        turnKind: "start",
        before: null,
        after: state,
        runs: new Map(),
      }).quality;

    expect(diagnose({ ...start, report })).toEqual({
      report: {
        sourcesFound: 12,
        sourcesCited: 5,
        documentsOpened: 7,
        removedCitations: 2,
        uncitedBranches: [
          { branchId: "b0", title: `${"t".repeat(199)}…` },
          ...uncited.slice(1, 10),
        ],
      },
      verification: {
        supported: 4,
        conflicted: 1,
        unsupported: 2,
        unresolved: 3,
        uncoveredObjectives: 2,
        coveredObjectives: 6,
      },
    });
    expect(diagnose({ ...start, report: finishedReport("md") })).toEqual({
      report: null,
      verification: null,
    });
    expect(diagnose(start)).toBeUndefined();
    const unwritten = deepResearchTurnDiagnostics({
      turnKind: "continue",
      before: start,
      after: { ...start, reportFailure: "Model down." },
      runs: new Map(),
    });
    expect(unwritten.summaryFailure).toBe("Model down.");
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

  it("records the clock times, the bounded session and run ids and the claim counts of an attempt", async () => {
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
        const claim = { text: "C", citationTokens: ["s1r1"] };
        return {
          text: "F",
          citationTokens: [],
          partial: false,
          claims: [
            { ...claim, quote: "Q" },
            { ...claim, quote: null },
          ],
        };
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
    expect(runs[0]).toMatchObject({ claims: 2, quotedClaims: 1 });
    expect(runs[1]).toMatchObject({ error: "boom", sessionId: `${"s".repeat(79)}…` });
    expect(runs[1]).not.toHaveProperty("claims");
  });

  it("reports the question of the research, not the text of the turn that approved or continued it", async () => {
    const stored = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const context = {
      request: { question: "Approve the research plan" },
      question: "Approve the research plan",
      searchMode: "none",
    } as ResearchExecutionContext;
    const recorder = (active: typeof stored | null) =>
      new DeepResearchTurnRecorder(
        context,
        { read: () => ({ status: "ready", active }), commit: async () => undefined } as never,
        { name: "model", toolCapabilities: {} as never },
        () => new Date(0),
      );

    expect(recorder(stored).diagnostics().question).toBe(stored.question);
    expect(recorder(null).diagnostics().question).toBe("Approve the research plan");
    const starting = recorder(null);
    await starting
      .observePort({
        read: () => ({ status: "ready", active: null }),
        commit: async () => undefined,
      } as never)
      .commit(stored, 0);
    expect(starting.diagnostics().question).toBe(stored.question);
  });

  it("emits the diagnostics of a turn that fails, before the failure", async () => {
    const recorder = new DeepResearchTurnRecorder(
      { request: { question: "Q" }, question: "Q", searchMode: "none" } as ResearchExecutionContext,
      { read: () => ({ status: "ready", active: null }), commit: async () => undefined } as never,
      { name: "model", toolCapabilities: {} as never },
      () => new Date(0),
    );
    recorder.setTurnKind("continue");
    const failure = new Error("commit rejected");
    const turn = (async function* () {
      yield { type: "status", message: "Working" } as const;
      throw failure;
    })();
    const events: unknown[] = [];
    const outcome = (async () => {
      for await (const event of withTurnDiagnostics(turn, recorder)) events.push(event);
    })();

    await expect(outcome).rejects.toBe(failure);
    expect(events).toEqual([
      { type: "status", message: "Working" },
      {
        type: "context",
        diagnostics: expect.objectContaining({
          deepResearch: expect.objectContaining({ turnKind: "continue" }),
        }),
      },
    ]);
  });

  it("records the fetches and the sources a runner reports for an attempt and leaves them out when it reports none", async () => {
    const state = gatheringResearch(researchPlan([researchBranch(1), researchBranch(2)]));
    const recorder = new DeepResearchTurnRecorder(
      { request: { question: "Q" }, question: "Q", searchMode: "none" } as ResearchExecutionContext,
      { read: () => ({ status: "ready", active: null }), commit: async () => undefined } as never,
      { name: "model", toolCapabilities: {} as never },
      () => new Date(0),
    );
    const usage = [
      { modelRounds: 2, searches: 3, evidenceItems: 4, fetches: 0, sources: 9 },
      { modelRounds: 2, searches: 3, evidenceItems: 4 },
    ];
    for (const [index, execution] of state.executions.entries()) {
      const runner: BranchRunner = {
        path: "main",
        run: async () => ({ text: "F", citationTokens: [], partial: false }),
        usage: () => usage[index],
      };
      await recorder
        .observeRunner(runner)
        .run(
          { ...execution, cycle: 0, kind: index === 0 ? "gather" : "test", task: "t" },
          { ...execution, attempt: 1, modelRounds: 1, searches: 1 },
          new AbortController().signal,
        );
    }
    await recorder
      .observePort({
        read: () => ({ status: "ready", active: null }) as never,
        commit: async () => undefined,
      })
      .commit(state, null);

    const runs = recorder.diagnostics().deepResearch!.works.map((work) => work.runs[0]!);

    expect(runs[0]).toMatchObject({ fetches: 0, sources: 9, claims: 0, quotedClaims: 0 });
    expect(runs[1]).not.toHaveProperty("claims");
    expect(runs[1]).not.toHaveProperty("fetches");
    expect(runs[1]).not.toHaveProperty("sources");
  });
  it("summarizes the stored report review: bounded rounds and calls, the problem cut, and no quote text", () => {
    const start = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const quoted = { ...reportRemark(1, 2, "p".repeat(201)), quote: "SECRET QUOTE" };
    const rounds: ReportReviewRound[] = [
      {
        remarks: [quoted, { ...reportRemark(2, 1, "short"), needs: "research" }],
        revised: true,
        declined: true,
        branches: ["branch-7"],
      },
      { remarks: [], revised: false },
      ...Array.from({ length: 3 }, () => ({ remarks: [], revised: false })),
    ];
    const diagnose = (review: ResearchReportReview | null, calls: ReviewCallDiagnostic[] = []) =>
      deepResearchTurnDiagnostics({
        turnKind: "continue",
        before: start,
        after: { ...start, ...(review ? { reportReview: review } : {}) },
        runs: new Map(),
        reviewCalls: calls,
      });

    const { review } = diagnose(
      reviewOf(rounds, "x".repeat(123)),
      Array.from({ length: 41 }, (_, index) => call(index)),
    );

    expect(review).toMatchObject({ draftChars: 123, done: true });
    expect(review!.rounds.map((round) => round.round)).toEqual([1, 2, 3, 4]);
    expect(review!.rounds[0]).toEqual({
      round: 1,
      revised: true,
      declined: true,
      branches: ["branch-7"],
      remarks: [
        { section: 2, needs: "rewrite", problem: `${"p".repeat(199)}…`, quoted: true },
        { section: 1, needs: "research", problem: "short", quoted: false },
      ],
    });
    expect(review!.rounds[1]).toMatchObject({ declined: false, branches: [], remarks: [] });
    expect(review!.calls).toHaveLength(40);
    expect(JSON.stringify(review)).not.toContain("SECRET QUOTE");
    expect(diagnose(null)).not.toHaveProperty("review");
  });

  it("keeps the last report review a commit of the turn carried and the review calls it was told of", async () => {
    const start = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const reviewing = {
      ...start,
      reportReview: reviewOf([{ remarks: [reportRemark(1, 1, "Unsupported.")], revised: true }]),
    };
    const completed = { ...start, phase: "completed" as const, report: finishedReport("md") };
    const recorder = new DeepResearchTurnRecorder(
      { request: { question: "Q" }, question: "Q", searchMode: "none" } as ResearchExecutionContext,
      { read: () => ({ status: "ready", active: null }), commit: async () => undefined } as never,
      { name: "model", toolCapabilities: {} as never },
      () => new Date(0),
    );
    const port = recorder.observePort({
      read: () => ({ status: "ready", active: null }) as never,
      commit: async () => undefined,
    });
    recorder.observeReview(call(1));
    recorder.observeReview({ ...call(1), kind: "revision", outcome: "cut" });

    await port.commit(reviewing, null);
    await port.commit(completed, 1);
    const { review, phaseAfter } = recorder.diagnostics().deepResearch!;

    expect(phaseAfter).toBe("completed");
    expect(review!.rounds).toMatchObject([{ round: 1, remarks: [{ problem: "Unsupported." }] }]);
    expect(review!.calls.map((entry) => entry.outcome)).toEqual(["ok", "cut"]);
  });
});
