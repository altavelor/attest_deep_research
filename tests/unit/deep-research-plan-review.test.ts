import {
  ENGLISH_RESEARCH_LABELS,
  admittedLevel,
  applyPlanProposal,
  autoPlanChoice,
  branchLevels,
  initialPlanReview,
  parsePlanProposal,
  parsePlanReviewChoice,
  planModeOf,
  reportFixRoom,
  addedStepRoom,
  reviewDue,
  validatePlan,
  validateResearchSection,
  type BranchExecution,
  type PlanProposal,
  type ProposedStep,
  type ResearchBranch,
  type ResearchPlan,
  type ResearchPreset,
  type ResearchState,
} from "@core/research/deepResearch";
import { pendingResearch, researchBranch, researchPlan } from "../support/deepResearch";

const NOW = "2026-01-02T00:00:00.000Z";
const QUOTE = "Spring tides & neap tides follow the moon";
const WEB_QUOTE = "Harbour tables list two high waters a day";

const after = (index: number, ...ids: number[]) =>
  researchBranch(index, { dependsOn: ids.map((id) => `branch-${id}`) });

const diamond = researchPlan([researchBranch(1), after(2, 1), after(3, 1), after(4, 2, 3)]);

function execution(
  index: number,
  state: BranchExecution["state"] = "pending",
  attempts = state === "pending" || state === "blocked" ? 0 : 1,
): BranchExecution {
  const claims = [
    { text: "Unquoted", citationTokens: ["s1r1"], quote: null },
    {
      text: `Claim of branch ${index}`,
      citationTokens: ["s1r1"],
      quote: index === 2 ? WEB_QUOTE : QUOTE,
    },
  ];
  return {
    workId: `branch-${index}-gather-1`,
    branchId: `branch-${index}`,
    state,
    path: attempts > 0 ? "main" : null,
    attempts,
    finding:
      state === "completed"
        ? { text: "Found", citationTokens: ["s1r1"], partial: false, claims }
        : null,
    terminalReason: null,
  };
}

const states = (...list: BranchExecution["state"][]) =>
  list.map((state, index) => execution(index + 1, state));

const reviewed = (reviewedLevel: number, rounds = 0) => ({
  ...initialPlanReview(),
  reviewedLevel,
  rounds,
});

function gathering(
  branches: readonly ResearchBranch[],
  executions: readonly BranchExecution[],
  preset: ResearchPreset = "thorough",
): ResearchState {
  const plan: ResearchPlan = researchPlan(branches, preset, { approvedAt: NOW });
  const attempts = executions.filter((entry) => entry.attempts > 0);
  return {
    ...pendingResearch(plan),
    phase: "gathering",
    pending: null,
    executions,
    budget: {
      consumed: { branchAttempts: attempts.length, modelRounds: 1, searches: 1, evidenceItems: 0 },
      attemptsByBranch: Object.fromEntries(attempts.map((entry) => [entry.branchId, 1])),
      activeMs: 1,
      openAllocations: [],
      closed: null,
      diagnostics: { inputTokens: null, outputTokens: null, fetches: 0 },
    },
    review: reviewed(0, 1),
  };
}

const found = gathering(
  [
    researchBranch(1),
    researchBranch(2, { sourceScope: "webOnly" }),
    researchBranch(3, { priority: "optional" }),
  ],
  states("completed", "completed", "pending"),
);

const step = (patch: object = {}) => ({
  title: "Check the harbour",
  task: "Compare the\n\nharbour tables",
  expectedOutput: "A table",
  reason: "The tables may disagree",
  evidence: { branch: "branch-1", quote: QUOTE.replace(/&/g, "&amp;") },
  objectives: [1, 1, 9],
  dependsOn: ["branch-2", "branch-3"],
  handoffFrom: ["branch-3"],
  ...patch,
});

const proposalOf = (state: ResearchState, reply: object) =>
  parsePlanProposal(`Here it is: ${JSON.stringify(reply)}`, state);

describe("research plan mode", () => {
  it("reads as propose unless the stored choice names this research and a known mode", () => {
    const stored = { researchId: "research-1", mode: "strict" };
    expect(planModeOf(stored, "research-1")).toBe("strict");
    expect(planModeOf({ ...stored, mode: "auto" }, "research-1")).toBe("auto");
    const proposing: [string, unknown][] = [
      ["nothing stored", undefined],
      ["null", null],
      ["not an object", "strict"],
      ["no research id", { mode: "strict" }],
      ["another research", { ...stored, researchId: "research-2" }],
      ["unknown mode", { ...stored, mode: "automatic" }],
    ];
    for (const [name, value] of proposing)
      expect(planModeOf(value, "research-1"), name).toBe("propose");
  });
});

describe("research plan review levels", () => {
  it("admits the level after the reviewed one, or a higher one that already made an attempt", () => {
    expect([...branchLevels(diamond).values()]).toEqual([0, 1, 1, 2]);
    const admitted = (executions: BranchExecution[], level: number) =>
      admittedLevel(diamond, executions, reviewed(level));
    expect(admitted(states("pending", "pending", "pending", "blocked"), -1)).toBe(0);
    expect(admitted(states("completed", "pending", "pending", "pending"), 0)).toBe(1);
    const interrupted = [execution(1, "completed"), execution(2, "pending", 1)];
    expect(admitted(interrupted, -1)).toBe(1);
  });

  it("is due at the highest unreviewed level with nothing unfinished below it", () => {
    const due = (list: BranchExecution["state"][], review = initialPlanReview()) =>
      reviewDue(diamond, states(...list), review, new Set());
    expect(due(["running", "pending", "pending", "pending"])).toBeNull();
    expect(due(["completed", "pending", "pending", "blocked"])).toBe(0);
    expect(due(["completed", "pending", "pending", "blocked"], reviewed(0))).toBeNull();
    expect(due(["completed", "completed", "running", "pending"], reviewed(0))).toBeNull();
    expect(due(["completed", "completed", "failed", "pending"], reviewed(0))).toBe(1);
    const finished: BranchExecution["state"][] = ["completed", "completed", "skipped", "failed"];
    expect(due(finished, reviewed(1, 2))).toBe(2);
    expect(due(finished, reviewed(1, 3))).toBeNull();
  });

  it("counts a deferred work and its pending dependants as held by the reserve", () => {
    const plan = researchPlan([
      researchBranch(1),
      researchBranch(2),
      after(3, 1),
      after(4, 2),
      after(5, 4),
    ]);
    const deferred = new Set(["branch-2-gather-1"]);
    const due = (third: BranchExecution["state"], held: ReadonlySet<string>) =>
      reviewDue(
        plan,
        states("completed", "pending", third, "pending", "pending").reverse(),
        initialPlanReview(),
        held,
      );
    expect(due("pending", deferred)).toBe(0);
    expect(due("completed", deferred)).toBe(2);
    expect(due("completed", new Set())).toBeNull();
  });
});

describe("research plan proposal", () => {
  it("builds an added step from its evidence and ignores extra waits from the model", () => {
    expect(proposalOf(found, { add: [step()] })).toEqual({
      add: [
        {
          branch: {
            branchId: "branch-4",
            title: "Check the harbour",
            task: "Compare the harbour tables",
            expectedOutput: "A table",
            priority: "optional",
            enabled: true,
            objectives: ["Objective"],
            sourceScope: "indexOnly",
            dependsOn: ["branch-1"],
            handoffFrom: ["branch-1"],
            origin: "review",
          },
          reason: "The tables may disagree",
          evidence: {
            branchId: "branch-1",
            claim: "Claim of branch 1",
            quote: QUOTE,
            citationTokens: ["s1r1"],
            sites: [],
          },
          mayCarryNotes: false,
        },
      ],
      cancel: [],
    });
    const verbatim = step({
      title: "t".repeat(201),
      task: "a".repeat(2001),
      expectedOutput: "e".repeat(2001),
      reason: "r".repeat(501),
      evidence: { branch: "branch-1", quote: QUOTE },
    });
    const noisy = step({
      title: "Check\u0000the\u0085harbour\u001b",
      task: "\u202aRead\u202ethe\u2066log\u2069",
      reason: "Hidden\u{e0000}tag\u{e007f}",
    });
    const [long, clean] = proposalOf(found, { add: [verbatim, noisy] }).add;
    expect(
      [long!.branch.title, long!.branch.task, long!.branch.expectedOutput, long!.reason].map(
        (text) => text.length,
      ),
    ).toEqual([200, 2000, 2000, 500]);
    expect([clean!.branch.title, clean!.branch.task, clean!.reason]).toEqual([
      "Check the harbour",
      "Read the log",
      "Hidden tag",
    ]);

    const budget = found.budget!;
    const replanned: ResearchState = {
      ...found,
      budget: {
        ...budget,
        consumed: { ...budget.consumed, branchAttempts: 5 },
        attemptsByBranch: { ...budget.attemptsByBranch, "branch-4": 2, "branch-6": 1 },
      },
    };
    const paused: ResearchState = {
      ...replanned,
      pending: { decisionId: "decision-2", kind: "plan-review", artifactRevision: 1 },
      review: { ...reviewed(0, 1), proposal: proposalOf(replanned, { add: [step(), step()] }) },
    };
    const stored = validateResearchSection({ schema: 1, active: paused, history: [] });

    expect(
      stored.ok && stored.value.active!.review!.proposal!.add.map((entry) => entry.branch.branchId),
    ).toEqual(["branch-5", "branch-7"]);
  });

  it("drops each added step that lacks a part or a quote of a completed branch, and only it", () => {
    const invalid: [string, unknown][] = [
      ["not an object", "step"],
      ["no title", step({ title: " " })],
      ["no task", step({ task: 7 })],
      ["no reason", step({ reason: undefined })],
      ["no evidence", step({ evidence: null })],
      ["unknown evidence branch", step({ evidence: { branch: "branch-9", quote: QUOTE } })],
      ["evidence branch not completed", step({ evidence: { branch: "branch-3", quote: QUOTE } })],
      ["invented quote", step({ evidence: { branch: "branch-1", quote: "Tides are random" } })],
      ["quote of another branch", step({ evidence: { branch: "branch-1", quote: WEB_QUOTE } })],
      ["quote that is not text", step({ evidence: { branch: "branch-1", quote: null } })],
    ];
    for (const [name, entry] of invalid) {
      const { add } = proposalOf(found, { add: [entry, step({ title: "Kept" })] });
      expect(
        add.map((kept) => kept.branch.title),
        name,
      ).toEqual(["Kept"]);
    }
    expect(parsePlanProposal('{"add": [', found)).toEqual({ add: [], cancel: [] });
  });

  it("cancels only an optional branch that has not started, and only with a reason", () => {
    const state = gathering(
      [
        researchBranch(1),
        researchBranch(2),
        researchBranch(3, { priority: "optional" }),
        researchBranch(4, { priority: "optional" }),
        researchBranch(5, { priority: "optional" }),
        researchBranch(6, { priority: "optional" }),
      ],
      [
        ...states("completed", "pending", "pending", "completed"),
        execution(5, "pending", 1),
        execution(6, "blocked"),
      ],
    );
    const kept = { branch: "branch-3", reason: "Answered" };
    const invalid: [string, unknown][] = [
      ["not an object", null],
      ["unknown branch", { branch: "branch-9", reason: "Answered" }],
      ["required branch", { branch: "branch-2", reason: "Answered" }],
      ["completed branch", { branch: "branch-4", reason: "Answered" }],
      ["interrupted branch", { branch: "branch-5", reason: "Answered" }],
      ["branch blocked before it started", { branch: "branch-6", reason: "Answered" }],
      ["no reason", { branch: "branch-3", reason: "" }],
    ];
    for (const [name, entry] of invalid) {
      expect(proposalOf(state, { cancel: [entry, kept] }).cancel, name).toEqual([
        { branchId: "branch-3", reason: "Answered" },
      ]);
    }
  });

  it("cuts added steps to the room left in the review cap and in the plan", () => {
    const added = (count: number, preset: ResearchPreset, patch: Partial<ResearchBranch> = {}) => {
      const branches = Array.from({ length: count }, (_, index) =>
        researchBranch(index + 1, index === 0 ? {} : patch),
      );
      const state = gathering(branches, [execution(1, "completed")], preset);
      return proposalOf(state, { add: [step(), step(), step(), step()] }).add.length;
    };
    expect(added(2, "balanced", { origin: "review" })).toBe(1);
    expect(added(4, "balanced", { origin: "review" })).toBe(0);
    expect(added(23, "thorough")).toBe(1);
  });

  it("gives a report review the least of the lifetime review cap, the plan total and the fix cap, and a plan review its own", () => {
    const planOf = (preset: ResearchPreset, total: number, review: number) =>
      researchPlan(
        Array.from({ length: total }, (_, index) =>
          researchBranch(index + 1, index < total - review ? {} : { origin: "review" }),
        ),
        preset,
      );
    expect(reportFixRoom(planOf("conservative", 2, 0))).toBe(0);
    expect(reportFixRoom(planOf("balanced", 6, 0))).toBe(3);
    expect(reportFixRoom(planOf("balanced", 13, 7))).toBe(1);
    expect(reportFixRoom(planOf("thorough", 22, 9))).toBe(2);
    expect(reportFixRoom(planOf("thorough", 24, 9))).toBe(0);
    expect(
      (["conservative", "balanced", "thorough"] as const).map((preset) =>
        addedStepRoom(planOf(preset, 2, 0)),
      ),
    ).toEqual([1, 2, 3]);
  });

  it("keeps the user's enabled cap apart from the branches a review added", () => {
    const check = (planned: number, review: number, preset: ResearchPreset = "conservative") =>
      validatePlan(
        researchPlan(
          Array.from({ length: planned + review }, (_, index) =>
            researchBranch(index + 1, index < planned ? {} : { origin: "review" }),
          ),
          preset,
        ),
      );
    expect(check(7, 2)).toBeNull();
    expect(check(8, 0)).toBe("A plan runs at most 7 enabled branches; disable or remove one.");
    expect(check(2, 3)).toBe(
      "The plan holds more branches from reviews than its preset allows (2).",
    );
    expect(check(8, 12, "thorough")).toBeNull();
    expect(check(8, 13, "thorough")).toBe(
      "The plan holds more branches from reviews than its preset allows (12).",
    );
  });
});

describe("research plan review decision", () => {
  const state = gathering(
    [
      researchBranch(1),
      after(2, 1),
      researchBranch(3, { priority: "optional", dependsOn: ["branch-2"] }),
      ...[4, 5, 6, 7].map((index) => researchBranch(index)),
    ],
    [execution(1, "completed"), ...[2, 3, 4, 5, 6, 7].map((index) => execution(index))],
    "conservative",
  );
  const proposal = proposalOf(state, {
    add: [step({ dependsOn: [] })],
    cancel: [{ branch: "branch-3", reason: "Answered" }],
  });
  const offered: ResearchState = {
    ...state,
    pending: { decisionId: "decision-2", kind: "stale-plan", artifactRevision: 1 },
    review: { ...reviewed(0, 1), proposal },
  };
  const apply = (from: ResearchState, add: string[], cancel: string[]) =>
    applyPlanProposal(from, { add, cancel }, NOW, ENGLISH_RESEARCH_LABELS);

  it("applies the accepted changes as a new plan revision that can be stored", () => {
    const result = apply(offered, ["branch-8"], ["branch-3"]);
    if (!result.ok) throw new Error(result.message);
    const next = result.state;
    expect(next).toMatchObject({
      revision: offered.revision + 1,
      pending: null,
      review: { proposal: null },
    });
    expect(next.plan!.revision).toBe(state.plan!.revision + 1);
    expect(next.plan!.branches).toEqual([...state.plan!.branches, proposal.add[0]!.branch]);
    expect(next.executions).toEqual([
      ...state.executions.slice(0, 2),
      {
        ...state.executions[2],
        state: "skipped",
        terminalReason: "Cancelled by the plan review: Answered",
      },
      ...state.executions.slice(3),
      execution(8),
    ]);
    expect(admittedLevel(next.plan!, next.executions, next.review!)).toBe(1);
    const section = { schema: 1, active: next, history: [] };
    const stored = validateResearchSection(section);
    expect(stored.ok && stored.value).toEqual(section);
    const rejected = apply(offered, [], []);
    expect(rejected.ok && rejected.state.executions).toEqual(state.executions);
  });

  it("refuses a choice naming anything the stored proposal cannot do", () => {
    const refused = {
      ok: false,
      code: "research-invalid-decision",
      message: "The decision names a change the proposal does not offer.",
    };
    const started = {
      ...offered,
      executions: offered.executions.map((entry) =>
        entry.branchId === "branch-3" ? execution(3, "completed") : entry,
      ),
    };
    expect(apply(offered, ["branch-9"], [])).toEqual(refused);
    expect(apply(offered, [], ["branch-4"])).toEqual(refused);
    expect(apply(started, [], ["branch-3"])).toEqual(refused);
    expect(apply(state, [], [])).toEqual(refused);
  });

  it("reads a choice only as two bounded lists of identifiers", () => {
    const choice = { add: ["branch-8"], cancel: [] };
    expect(parsePlanReviewChoice({ ...choice, extra: 1 })).toEqual(choice);
    const widest = { add: [], cancel: Array.from({ length: 24 }, () => "branch-1") };
    expect(parsePlanReviewChoice(widest)).toEqual(widest);
    const malformed = [
      null,
      { add: [] },
      { ...choice, add: ["no id!"] },
      { ...choice, cancel: Array.from({ length: 25 }, () => "branch-1") },
    ];
    for (const value of malformed) expect(parsePlanReviewChoice(value)).toBeNull();
  });
});

describe("automatic plan choice", () => {
  const web = researchBranch(8, {
    sourceScope: "webOnly",
    origin: "review",
    dependsOn: ["branch-1"],
    handoffFrom: ["branch-1"],
  });
  const withProposal = (proposal: PlanProposal | null): ResearchState => ({
    ...found,
    review: { ...reviewed(0, 1), proposal },
  });
  const offered = proposalOf(found, {
    add: [step({ dependsOn: [] }), step({ title: "Second" })],
    cancel: [{ branch: "branch-3", reason: "Answered" }],
  });

  it("adds every step of the proposal and cancels nothing", () => {
    expect(offered.add).toHaveLength(2);
    expect(autoPlanChoice(withProposal(offered))).toEqual({
      add: offered.add.map(({ branch }) => branch.branchId),
      cancel: [],
    });
  });

  it("leaves a proposal to the user when it adds nothing, a step may carry notes or one sends them to the web", () => {
    const [first, second] = offered.add as [ProposedStep, ProposedStep];
    const cases: [string, PlanProposal][] = [
      ["cancellation only", { add: [], cancel: offered.cancel }],
      ["may carry notes", { ...offered, add: [first, { ...second, mayCarryNotes: true }] }],
      ["handoff to the web", { ...offered, add: [first, { ...second, branch: web }] }],
    ];
    for (const [name, proposal] of cases)
      expect(autoPlanChoice(withProposal(proposal)), name).toBeNull();
    expect(autoPlanChoice(withProposal(null))).toBeNull();
  });
});
