import {
  MAX_PLAN_LIST_ITEMS,
  MAX_RESEARCH_BRANCHES,
  MAX_RESEARCH_HISTORY,
  MAX_RESEARCH_SECTION_BYTES,
  DEEP_RESEARCH_SCHEMA,
  endResearch,
  fitResearchSection,
  initialExecutions,
  nextResearchSection,
  validateResearchSection,
  type ResearchHypothesis,
  type ResearchPlan,
  type ResearchState,
} from "@core/research/deepResearch";
import { pendingResearch, researchBranch, researchPlan } from "../support/deepResearch";

function ended(plan = researchPlan(), patch: Partial<ResearchState> = {}): ResearchState {
  const pending = pendingResearch(plan);
  return endResearch(
    { ...pending, plan: { ...plan, approvedAt: pending.updatedAt }, ...patch },
    "cancelled",
    "Stopped",
    pending.updatedAt,
  );
}

function maximalPlan(): ResearchPlan {
  const repeat = (length: number) => "я".repeat(length);
  return researchPlan(
    Array.from({ length: MAX_RESEARCH_BRANCHES }, (_, index) =>
      researchBranch(index + 1, {
        title: repeat(200),
        task: repeat(300),
        expectedOutput: repeat(300),
      }),
    ),
    "thorough",
    { reportOutline: Array.from({ length: MAX_PLAN_LIST_ITEMS }, () => repeat(200)) },
  );
}

describe("finished research plan snapshots", () => {
  it("bounds the plan and preserves the reason an unstarted item could not run", () => {
    const branch = researchBranch(1, {
      title: "a".repeat(198) + "😀 surplus",
      task: "b".repeat(301),
      expectedOutput: "c".repeat(300),
    });
    const plan = researchPlan([branch], "balanced", {
      reportOutline: Array.from({ length: 13 }, () => "d".repeat(201)),
    });
    const execution = {
      ...initialExecutions(plan)[0]!,
      state: "failed" as const,
      terminalReason: "e".repeat(201),
    };
    const finished = nextResearchSection(null, ended(plan, { executions: [execution] }));
    const read = validateResearchSection(JSON.parse(JSON.stringify(finished)));
    expect(read.ok && read.value.history[0]?.plan).toEqual({
      revision: plan.revision,
      preset: plan.preset,
      reportOutline: Array.from({ length: 12 }, () => "d".repeat(199) + "…"),
      branches: [
        {
          branchId: branch.branchId,
          title: "a".repeat(198) + "…",
          task: "b".repeat(299) + "…",
          expectedOutput: branch.expectedOutput,
          enabled: true,
          priority: "required",
          dependsOn: [],
          handoffFrom: [],
          state: "skipped",
          partial: false,
          reason: "e".repeat(199) + "…",
          sources: 0,
        },
      ],
      hypotheses: null,
    });
  });

  it("counts source identities and the reported hypothesis revisions after gathering", () => {
    const plan = researchPlan([
      researchBranch(1),
      researchBranch(2),
      researchBranch(3, { priority: "optional" }),
    ]);
    const executions = initialExecutions(plan);
    const exhausted = {
      ...executions[2]!,
      state: "skipped" as const,
      attempts: plan.limits.attemptsPerBranch,
      terminalReason: "No sources were found.",
    };
    const hypothesis: ResearchHypothesis = {
      hypothesisId: "hypothesis-1",
      revision: 1,
      previousRevision: null,
      branchId: "branch-1",
      claim: "Claim",
      alternative: "Alternative",
      prediction: "Prediction",
      disconfirmation: "Disconfirmation",
      status: "disconfirmed",
      observationIds: [],
    };
    const section = nextResearchSection(
      null,
      ended(plan, {
        executions: [
          {
            ...executions[0]!,
            state: "completed",
            finding: {
              text: "This finding stays private.",
              citationTokens: ["source-1:revision-1", "source-1:revision-2", "source-2:revision-1"],
              partial: true,
            },
          },
          exhausted,
        ],
        discovery: {
          hypotheses: [
            hypothesis,
            { ...hypothesis, revision: 2, previousRevision: 1, status: "supported" },
            { ...hypothesis, hypothesisId: "hypothesis-2", status: "untested" },
            {
              ...hypothesis,
              hypothesisId: "hypothesis-2",
              revision: 2,
              previousRevision: 1,
              status: "inconclusive",
            },
          ],
          tests: [],
          observations: [],
          cycles: [1, 2].map((ordinal) => ({
            ordinal,
            workIds: [],
            decision: "finish",
            reason: "",
          })),
          notes: [],
          executions: [],
          omissions: [],
        },
      }),
    );

    const snapshot = section.history[0]?.plan;
    expect(snapshot?.branches[0]).toMatchObject({ sources: 2, partial: true });
    expect(snapshot?.branches[1]).toMatchObject({ state: "pending", sources: 0 });
    expect(snapshot?.branches[2]).toMatchObject({
      state: "failed",
      reason: exhausted.terminalReason,
    });
    expect(exhausted.state).toBe("skipped");
    expect(snapshot?.hypotheses).toEqual({ cycles: 1, total: 3, supported: 1, disconfirmed: 1 });
    expect(JSON.stringify(snapshot)).not.toMatch(/This finding stays private|source-1|Claim/u);
  });

  it("stores the held review rounds and the round of each added item, dropping a malformed value alone", () => {
    const plan = researchPlan(
      [researchBranch(1), researchBranch(2, { origin: "review", reviewRound: 2 })],
      "balanced",
    );
    const round = { remarks: [], revised: true };
    const state = ended(plan, {
      reportReview: { draft: "", concise: false, cut: false, rounds: [round, round], done: true },
    });
    const stored = JSON.parse(JSON.stringify(nextResearchSection(null, state))) as {
      history: { plan: Record<string, unknown> & { branches: Record<string, unknown>[] } }[];
    };
    const snapshot = stored.history[0]!.plan;
    expect(snapshot.reviewRounds).toBe(2);
    expect(snapshot.branches.map((branch) => branch.round)).toEqual([undefined, 2]);
    const unreviewed = nextResearchSection(null, ended(plan)).history[0]!.plan!;
    expect(unreviewed).not.toHaveProperty("reviewRounds");
    const counted = (rounds: (typeof round)[], asked?: number) =>
      nextResearchSection(
        null,
        ended(plan, {
          reportReview: {
            draft: "",
            concise: false,
            cut: false,
            rounds,
            ...(asked === undefined ? {} : { asked }),
            done: true,
          },
        }),
      ).history[0]!.plan!;
    expect(counted([], 1).reviewRounds).toBe(1);
    expect(counted([round, round], 1).reviewRounds).toBe(2);
    expect(counted([])).not.toHaveProperty("reviewRounds");

    const read = (patch: Record<string, unknown>, branch: Record<string, unknown> = {}) => {
      const changed = {
        ...snapshot,
        ...patch,
        branches: [snapshot.branches[0], { ...snapshot.branches[1], ...branch }],
      };
      const entry = { ...stored.history[0], plan: changed };
      const result = validateResearchSection({ ...stored, history: [entry] });
      return result.ok ? result.value.history[0]!.plan : undefined;
    };
    expect(read({})?.reviewRounds).toBe(2);
    for (const reviewRounds of [0, 3, 1.5, "2"]) {
      const kept = read({ reviewRounds });
      expect(kept).toBeDefined();
      expect(kept).not.toHaveProperty("reviewRounds");
      expect(kept?.branches[1]?.round).toBe(2);
    }
    for (const round of [0, 3, 1.5, "2"]) {
      const kept = read({}, { round });
      expect(kept?.reviewRounds).toBe(2);
      expect(kept?.branches).toHaveLength(2);
      expect(kept?.branches[1]).not.toHaveProperty("round");
    }
    expect(read({}, { origin: undefined })?.branches[1]).not.toHaveProperty("round");
  });

  it("only writes a snapshot for an approved plan and omits unsupported hypothesis testing", () => {
    const plan = researchPlan(undefined, "conservative");
    const pending = pendingResearch(plan);
    const cancelled = endResearch(pending, "cancelled", "Stopped", pending.updatedAt);
    expect(nextResearchSection(null, cancelled).history[0]).not.toHaveProperty("plan");
    expect(nextResearchSection(null, ended(plan)).history[0]?.plan?.hypotheses).toBeNull();
  });

  it.each([
    ["unknown execution state", { state: "unknown" }, {}],
    ["missing source", { dependsOn: ["missing"] }, {}],
    ["cyclic dependencies", { dependsOn: ["branch-2"] }, { dependsOn: ["branch-1"] }],
    ["oversized task", { task: "a".repeat(301) }, {}],
    ["duplicate branch id", { branchId: "branch-2" }, {}],
    ["handoff outside dependencies", { handoffFrom: ["branch-2"] }, {}],
  ])("drops a snapshot with %s and preserves its history entry", (_name, first, second) => {
    const section = nextResearchSection(null, ended());
    const { plan, ...entry } = section.history[0]!;
    const invalid = {
      ...plan,
      branches: [
        { ...plan?.branches[0], ...first },
        { ...plan?.branches[1], ...second },
      ],
    };
    const result = validateResearchSection({ ...section, history: [{ ...entry, plan: invalid }] });
    expect(result.ok && result.value.history).toEqual([entry]);
  });

  it("removes the oldest snapshot before dropping entries or touching active findings", () => {
    const plan = maximalPlan();
    const state = ended(plan);
    const section = nextResearchSection(null, state);
    const entry = section.history[0]!;
    const { plan: _plan, ...plainEntry } = entry;
    const history = [
      entry,
      { ...entry, researchId: "older" },
      { ...plainEntry, researchId: "oldest" },
    ];
    const encoded = new TextEncoder().encode(
      JSON.stringify({ ...section, active: state, history }),
    );
    const question = state.question + "q".repeat(MAX_RESEARCH_SECTION_BYTES - encoded.length + 1);
    const active = { ...state, phase: "gathering" as const, question };
    const fit = fitResearchSection({ ...section, active, history });
    expect(fit?.active).toBe(active);
    expect(fit?.history.map((item) => [item.researchId, Boolean(item.plan)])).toEqual([
      [entry.researchId, true],
      ["older", false],
      ["oldest", false],
    ]);
    expect(history[1]?.plan).toBe(entry.plan);
  });

  it("keeps ten maximal snapshots with Cyrillic text within the byte cap", () => {
    const plan = maximalPlan();
    let section: ReturnType<typeof nextResearchSection> = {
      schema: DEEP_RESEARCH_SCHEMA,
      active: null,
      history: [],
    };
    const executions = initialExecutions(plan).map((execution) => ({
      ...execution,
      state: "failed" as const,
      terminalReason: "я".repeat(200),
    }));
    for (let index = 0; index < MAX_RESEARCH_HISTORY; index++) {
      section = nextResearchSection(
        section,
        ended(plan, { executions, researchId: `finished-${index}` }),
      );
    }
    const fit = fitResearchSection(section);
    expect(fit?.history).toEqual(section.history);
    expect(fit?.history.map((entry) => entry.plan?.branches.length)).toEqual(
      Array.from({ length: MAX_RESEARCH_HISTORY }, () => MAX_RESEARCH_BRANCHES),
    );
  });
});
