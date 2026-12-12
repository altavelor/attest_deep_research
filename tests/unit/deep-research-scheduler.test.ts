import { createResearchLabelCatalogue } from "@adapters/i18n";
import { label } from "@core/research/deepResearch";
import { ENGLISH_RESEARCH_LABELS } from "@core/research/deepResearch";
import {
  UnusableBranchSessionError,
  ResearchScheduler,
  SubAgentBranchRunner,
  type BranchRunner,
} from "@application/use-cases/research/deep-research";
import type { SubAgentDelegator } from "@application/ports/subAgent";
import {
  ResearchBudgetOwner,
  blockDependants,
  budgetLimits,
  withoutStaleRunRefs,
  type BranchExecution,
  initialExecutions,
  isPlanStale,
  nextReadyExecution,
  reportDecision,
  SOURCE_READING_INSTRUCTION,
  BRANCH_CLAIMS_INSTRUCTION,
  DATA_TABLE_INSTRUCTION,
  type ResearchWork,
  branchLanguageInstruction,
  MAX_COMPOSED_BRANCH_TASK_CHARS,
  BRANCH_TASK_WRAPPER_CHARS,
  closedTaskPart,
  MAX_BRANCH_BRIEF_CHARS,
  branchBriefText,
  branchTaskText,
  openWorks,
  dependencyGapText,
  MAX_GAP_TEXT_CHARS,
  type ResearchBranch,
} from "@core/research/deepResearch";
import { validateSubAgentTaskInput } from "@core/research";
import { redactSensitiveText } from "@shared";
import { executionConsistent } from "@core/research/deepResearch/executionValidation";
import { unreadWebFinding } from "@application/use-cases/research/deep-research/branchRunner";
import { gatheringResearch, researchBranch, researchPlan } from "../support/deepResearch";
import { retrieved, webSource } from "../support/factories";
import { runSummary } from "../support/subAgentInspection";
import { deferred } from "../support/subAgentSessions";
import { settle } from "../support/async";
import { runPastDeadline } from "../support/timers";
import {
  STOP_SETTLE_MS,
  type ResearchSchedulerRunners,
} from "@application/use-cases/research/deep-research/ResearchScheduler";

const plan = researchPlan(
  [
    researchBranch(1),
    researchBranch(2, { dependsOn: ["branch-1"] }),
    researchBranch(3, { priority: "optional", objectives: [] }),
    researchBranch(4, { objectives: [] }),
  ],
  "thorough",
  { approvedAt: "2026-01-01T00:00:00.000Z" },
);
const settled = (states: Record<string, string>) =>
  initialExecutions(plan).map((execution) => ({
    ...execution,
    state: (states[execution.branchId] ?? execution.state) as typeof execution.state,
    finding:
      states[execution.branchId] === "completed"
        ? { text: "F", citationTokens: [], partial: false }
        : null,
  }));

const RU_LABELS = createResearchLabelCatalogue().labelsFor("ru");

describe("deep research scheduling rules", () => {
  it.each([
    ["required", ["failed", "blocked", "skipped", "pending"], "branch-4"],
    ["optional", ["failed", "pending", "skipped", "pending"], "branch-2"],
  ] as const)(
    "lets the dependants of a failed %s branch block or go on",
    (priority, states, next) => {
      const ranked = {
        ...plan,
        branches: [{ ...plan.branches[0]!, priority }, ...plan.branches.slice(1)],
      };
      const executions = blockDependants(
        settled({ "branch-1": "failed", "branch-3": "skipped" }),
        ranked,
        RU_LABELS,
      );

      expect(executions.map((execution) => execution.state)).toEqual(states);
      expect(executions[1]!.terminalReason).toBe(
        priority === "required"
          ? label(RU_LABELS, "dependsOnFailed", { title: plan.branches[0]!.title })
          : null,
      );
      expect(nextReadyExecution(executions, ranked)?.branchId).toBe(next);
      expect(blockDependants(settled({}).slice(1), ranked, RU_LABELS)[0]!.state).toBe("blocked");
      expect(
        nextReadyExecution(
          settled({ "branch-1": "running", "branch-3": "completed", "branch-4": "completed" }),
          ranked,
        ),
      ).toBeNull();
    },
  );

  it("reports partial when a required branch is missing and failed when none completed", () => {
    expect(
      reportDecision(
        plan,
        settled({ "branch-1": "completed", "branch-3": "completed" }),
        "Stop.",
        ENGLISH_RESEARCH_LABELS,
      ),
    ).toMatchObject({
      kind: "report",
      quality: "partial",
      completedBranches: ["branch-1", "branch-3"],
      missingBranches: [
        { branchId: "branch-2", title: "Branch 2" },
        { branchId: "branch-4", title: "Branch 4" },
      ],
    });
    expect(
      reportDecision(plan, settled({ "branch-1": "failed" }), "Stop.", ENGLISH_RESEARCH_LABELS),
    ).toEqual({
      kind: "failed",
      reason: "No branch completed. Stop.",
    });
  });

  it("treats a web plan as stale from exactly 24 hours", () => {
    const web = researchPlan([researchBranch(1, { sourceScope: "webOnly" })], "thorough", {
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(isPlanStale(web, "2026-01-01T23:59:59.999Z")).toBe(false);
    expect(isPlanStale(web, "2026-01-02T00:00:00.000Z")).toBe(true);
  });

  it("treats an index plan as stale from exactly seven days, also with a disabled web branch", () => {
    const mixed = researchPlan(
      [researchBranch(1), researchBranch(2, { sourceScope: "webOnly", enabled: false })],
      "thorough",
      { approvedAt: "2026-01-01T00:00:00.000Z" },
    );
    expect(isPlanStale(mixed, "2026-01-07T23:59:59.999Z")).toBe(false);
    expect(isPlanStale(mixed, "2026-01-08T00:00:00.000Z")).toBe(true);
  });
});

describe("unread source count", () => {
  it("counts each unread page once and stops at the bound a stored finding accepts", () => {
    const chunk = (index: number) =>
      retrieved(`chunk-${index}`, webSource(`https://e.test/${index}`), "T");
    const evidence = Array.from({ length: 205 }, (_, index) => chunk(index));
    const snapshot = { evidence, citations: [], provenance: [] };

    expect(
      unreadWebFinding({ ...snapshot, evidence: [chunk(1), chunk(1), chunk(2)] }, new Set())
        .unreadSourceCount,
    ).toBe(2);
    expect(unreadWebFinding(snapshot, new Set()).unreadSourceCount).toBe(200);
  });
});

describe("run references of a replaced session", () => {
  it("drops the references to a session that is no longer mapped to its branch", () => {
    const state = gatheringResearch(plan);
    const ref = (sessionId: string) => ({ sessionId, runId: "run-1", resultRevision: 1 });
    const run = (branchId: string, sessionId: string, workId: string) => ({
      ...initialExecutions(plan)[0]!,
      workId,
      branchId,
      path: "sub-agent" as const,
      runRef: ref(sessionId),
    });
    const next = withoutStaleRunRefs(
      {
        ...state,
        executions: [run("branch-1", "s-old", "w-1"), run("branch-2", "s-2", "w-2")],
        discovery: { executions: [run("branch-1", "s-old", "t-1")] } as never,
        verification: { followUps: [run("branch-1", "s-old", "f-1")] } as never,
      },
      { "branch-1": "s-new", "branch-2": "s-2" },
    );

    expect(next.executions.map((entry) => entry.runRef?.sessionId)).toEqual([undefined, "s-2"]);
    expect(next.discovery!.executions[0]!.runRef).toBeUndefined();
    expect(next.verification!.followUps[0]!.runRef).toBeUndefined();
  });
});

describe("deep research child session scheduling", () => {
  const finding = { text: "F", citationTokens: [], partial: false };
  const gatherWorks = (plan: ReturnType<typeof researchPlan>) =>
    plan.branches.map((branch) => ({
      workId: `${branch.branchId}-gather-1`,
      branchId: branch.branchId,
      cycle: 1,
      kind: "gather" as const,
      task: "T",
    }));
  const schedulerFor = (
    plan: ReturnType<typeof researchPlan>,
    owner: ResearchBudgetOwner,
    runners: ResearchSchedulerRunners,
    waveSize: number,
    barrier: (executions: readonly BranchExecution[]) => Promise<void> = async () => undefined,
  ) =>
    new ResearchScheduler({
      plan,
      executions: initialExecutions(plan),
      owner,
      runners,
      waveSize,
      signal: new AbortController().signal,
      setTimer: () => () => undefined,
      barrier,
    });

  it("starts every free slot in one step and lets the branches beyond the wave wait for a slot", async () => {
    const grown = researchPlan(
      Array.from({ length: 5 }, (_, index) => researchBranch(index + 1)),
      "conservative",
      { approvedAt: "2026-01-01T00:00:00.000Z" },
    );
    const owner = new ResearchBudgetOwner(budgetLimits(grown), () => 0, 5);
    owner.open(null);
    let active = 0;
    let peak = 0;
    const started: string[] = [];
    const tasks: string[] = [];
    const releases: (() => void)[] = [];
    const child: BranchRunner = {
      path: "sub-agent",
      run: (work) => {
        started.push(work.branchId);
        tasks.push(work.task);
        active += 1;
        peak = Math.max(peak, active);
        return new Promise((resolve) =>
          releases.push(() => {
            active -= 1;
            resolve(finding);
          }),
        );
      },
    };
    const barriers: string[][] = [];
    const running = schedulerFor(
      grown,
      owner,
      { main: { path: "main", run: () => Promise.reject(new Error("unused")) }, subAgent: child },
      3,
      async (executions) => {
        barriers.push(
          executions.filter((entry) => entry.state === "running").map((entry) => entry.branchId),
        );
      },
    ).run(gatherWorks(grown));
    await settle();

    expect(started).toEqual(["branch-1", "branch-2", "branch-3"]);
    expect(barriers[0]).toEqual(["branch-1", "branch-2", "branch-3"]);
    releases[0]!();
    await settle();
    expect(started).toEqual(["branch-1", "branch-2", "branch-3", "branch-4"]);
    while (releases.length > 0 && started.length < 5) {
      releases.shift()!();
      await settle();
    }
    for (const release of releases) release();
    const executions = await running;

    expect(peak).toBe(3);
    expect(new Set(tasks)).toEqual(
      new Set([
        `T\n\n${BRANCH_CLAIMS_INSTRUCTION}\n\n${DATA_TABLE_INSTRUCTION}\n\n${SOURCE_READING_INSTRUCTION}\n\n${branchLanguageInstruction("en")}`,
      ]),
    );
    expect(executions.map((entry) => [entry.state, entry.path])).toEqual(
      Array(5).fill(["completed", "sub-agent"]),
    );
  });

  it("composes the brief of a gather work from its filled parts and keeps them through redaction", () => {
    const question = "How do the costs compare?";
    const brief = (patch: Partial<ResearchBranch>) =>
      openWorks({
        ...gatheringResearch(researchPlan([researchBranch(1, { task: "Do", ...patch })])),
        question,
      })[0]!.task;
    const context =
      `Part of the research question: ${question}\n\n` +
      "Prefer the newest data and state the year of every figure. When the newest you find is more than two years old, search once more naming the current year, and say if nothing newer exists.";

    expect(brief({ objectives: ["Objective", " "], expectedOutput: "A table" })).toBe(
      `Do\n\n${context}\n\nObjectives this branch serves:\n- Objective\n\nExpected output: A table`,
    );
    expect(brief({ task: "Check the token:", objectives: [], expectedOutput: " " })).toBe(
      `Check the token:.\n\n${context}`,
    );
    expect(brief({ expectedOutput: "" })).toBe(
      `Do\n\n${context}\n\nObjectives this branch serves:\n- Objective`,
    );
    expect(brief({ objectives: [], expectedOutput: "A table" })).toBe(
      `Do\n\n${context}\n\nExpected output: A table`,
    );
    expect(
      redactSensitiveText(
        branchBriefText(
          researchBranch(1, {
            task: "Check the token:",
            objectives: ["Find the password:", "Name the secret="],
          }),
          question,
        ),
      ),
    ).toBe(
      `Check the token=[redacted]\n\n${context}\n\nObjectives this branch serves:\n` +
        "- Find the password=[redacted]\n- Name the secret=[redacted]\n\nExpected output: Findings",
    );
  });

  it("keeps the brief within its bound with the whole task and counts the omitted objectives", () => {
    const task = "t".repeat(4_000);
    const question = "How do the costs compare?";
    const brief = (objectives: string[], expectedOutput: string) =>
      branchBriefText(researchBranch(1, { task, objectives, expectedOutput }), question);
    const long = Array.from({ length: 12 }, (_, index) => `${index}${"o".repeat(999)}`);
    const roomBeforeContext =
      MAX_BRANCH_BRIEF_CHARS - `${task}\n\nObjectives this branch serves:\n- `.length;

    const many = brief(long, "A table");
    const cut = brief(long, "e".repeat(5_000));

    expect(many.startsWith(`${task}\n\n`)).toBe(true);
    expect(
      many.endsWith(`- ${long[2]}\n(9 more objectives omitted)\n\nExpected output: A table`),
    ).toBe(true);
    expect(cut).toHaveLength(MAX_BRANCH_BRIEF_CHARS);
    expect(cut).toContain(`- ${long[2]}\n(9 more objectives omitted)\n\nExpected output: eee`);
    const edge = brief([`Boundary objective ${"o".repeat(roomBeforeContext - 19)}`], "");
    expect(edge).toHaveLength(MAX_BRANCH_BRIEF_CHARS);
    expect(edge).toMatch(/\n- Boundary objective o+…$/u);
    expect(brief(["o".repeat(roomBeforeContext + 1)], "")).toMatch(
      /\(1 more objectives omitted\)$/u,
    );
    expect(branchTaskText(cut, "x".repeat(35)).length).toBeLessThanOrEqual(
      MAX_COMPOSED_BRANCH_TASK_CHARS,
    );

    const objective = `Boundary objective ${"o".repeat(3_650)} "token": "${"fake-objective ".repeat(8)}"`;
    const branch = researchBranch(1, { task, objectives: [objective] });
    const state = gatheringResearch(
      researchPlan([branch], "thorough", { objectives: [objective] }),
    );
    const redacted = openWorks({ ...state, question }, redactSensitiveText)[0]!.task;
    expect(redacted).toContain('"token": "[redacted]"');
    expect(redacted).not.toContain("fake-objective");
  });

  it("caps the question at 1,000 characters and keeps the branch objectives", () => {
    const question = "q".repeat(1_000);
    const brief = branchBriefText(researchBranch(1), `${question}tail`);

    expect(brief).toContain(`Part of the research question: ${question}\n\n`);
    expect(brief).toContain("Objectives this branch serves:\n- Objective");
    const nearBoundary = "q".repeat(999);
    for (const continuation of ["😀", "<"]) {
      expect(branchBriefText(researchBranch(1), nearBoundary + continuation)).toContain(
        `Part of the research question: ${nearBoundary}\n\n`,
      );
    }
  });

  it("redacts a work task, cuts it to the bound of its kind and closes its ending within it", async () => {
    const one = researchPlan([researchBranch(1)], "balanced", {
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    const dispatch = async (task: string, kind: ResearchWork["kind"] = "gather") => {
      const owner = new ResearchBudgetOwner(budgetLimits(one), () => 0, 1);
      owner.open(null);
      let dispatched = "";
      const child: BranchRunner = {
        path: "sub-agent",
        run: async (work) => {
          dispatched = work.task;
          return finding;
        },
      };
      await new ResearchScheduler({
        language: "x".repeat(35),
        plan: one,
        executions: initialExecutions(one),
        owner,
        runners: { main: child, subAgent: child },
        waveSize: 1,
        signal: new AbortController().signal,
        setTimer: () => () => undefined,
        barrier: async () => undefined,
      }).run([{ ...gatherWorks(one)[0]!, kind, task }]);
      return dispatched;
    };

    const heavy = await dispatch("token:x;".repeat(2_000));
    const heavyTest = await dispatch("token:x;".repeat(2_000), "test");
    const followUp = await dispatch("Do", "follow-up");
    const open = await dispatch("Check the token:");
    const cutOpen = await dispatch(`${"a".repeat(MAX_BRANCH_BRIEF_CHARS - 1)}:b`);
    const straddling = await dispatch(
      `${"a".repeat(MAX_BRANCH_BRIEF_CHARS - 25)}"token": "${"zq".repeat(20)}"`,
    );

    expect(heavy.startsWith("token=[redacted];token=[redacted];")).toBe(true);
    const requests = `\n\n${BRANCH_CLAIMS_INSTRUCTION}\n\n${DATA_TABLE_INSTRUCTION}`;
    expect(heavy).toHaveLength(
      MAX_BRANCH_BRIEF_CHARS + requests.length + BRANCH_TASK_WRAPPER_CHARS,
    );
    expect(redactSensitiveText(heavy)).toContain(`${requests}\n\n`);
    for (const instruction of [BRANCH_CLAIMS_INSTRUCTION, DATA_TABLE_INSTRUCTION]) {
      expect(heavyTest).not.toContain(instruction);
      expect(followUp).not.toContain(instruction);
    }
    expect(heavyTest).toHaveLength(MAX_COMPOSED_BRANCH_TASK_CHARS);
    expect(
      validateSubAgentTaskInput(redactSensitiveText(heavy), "direct", "deep-research").ok,
    ).toBe(true);
    expect(redactSensitiveText(open)).toContain(
      `Check the token=[redacted]\n\n${BRANCH_CLAIMS_INSTRUCTION}`,
    );
    expect(cutOpen).toHaveLength(
      MAX_BRANCH_BRIEF_CHARS + requests.length + BRANCH_TASK_WRAPPER_CHARS - 1,
    );
    expect(straddling).toContain('"token": "[redacted]"');
    expect(straddling).not.toContain("zq");
  });

  it("runs the dependant of optional branches that did not complete and names them in its task", async () => {
    const waiting = researchPlan(
      [
        researchBranch(1, { title: "password=hunter2", priority: "optional" }),
        researchBranch(2, { title: "Done", priority: "optional" }),
        researchBranch(3, { title: "Costs", priority: "optional" }),
        researchBranch(4, { title: "the API token:", priority: "optional" }),
        researchBranch(5, {
          task: "Check the secret:",
          dependsOn: ["branch-1", "branch-2", "branch-3", "branch-4"],
        }),
      ],
      "balanced",
      { approvedAt: "2026-01-01T00:00:00.000Z" },
    );
    const owner = new ResearchBudgetOwner(budgetLimits(waiting), () => 0, 5);
    owner.open(null);
    for (let attempt = 0; attempt < budgetLimits(waiting).attemptsPerBranch; attempt += 1) {
      const used = owner.allocate(`old-${attempt}`, "branch-1", "branch-1");
      if (used.ok) owner.settle(used.allocation, { modelRounds: 1, searches: 1, evidenceItems: 0 });
    }
    const states = ["pending", "completed", "blocked", "failed", "pending"] as const;
    const tasks: string[] = [];
    const child: BranchRunner = {
      path: "sub-agent",
      run: async (work) => {
        tasks.push(work.task);
        return finding;
      },
    };
    const works = gatherWorks(waiting).map((work, index) => ({
      ...work,
      task: waiting.branches[index]!.task,
    }));

    await new ResearchScheduler({
      plan: waiting,
      executions: initialExecutions(waiting).map((execution, index) => ({
        ...execution,
        state: states[index]!,
      })),
      owner,
      runners: { main: child, subAgent: child },
      waveSize: 2,
      signal: new AbortController().signal,
      setTimer: () => () => undefined,
      barrier: async () => undefined,
    }).run([works[0]!, works[4]!]);

    const tail = `${BRANCH_CLAIMS_INSTRUCTION}\n\n${DATA_TABLE_INSTRUCTION}\n\n${SOURCE_READING_INSTRUCTION}\n\n${branchLanguageInstruction("en")}`;
    const missing =
      "These branches this one builds on did not complete, so their results are missing: ";
    const ask = "Say what stays unknown because of that.";
    expect(tasks).toEqual([
      `Check the secret:.\n\n${missing}password=[redacted], Costs, the API token:. ${ask}\n\n${tail}`,
    ]);
    expect(redactSensitiveText(tasks[0]!)).toBe(
      `Check the secret=[redacted]\n\n${missing}password=[redacted], Costs, the API token=[redacted] ${ask}\n\n${tail}`,
    );
  });

  it("escapes the missing titles and cuts them so the note stays within its bound", () => {
    const frame = dependencyGapText([""]).length;
    const whole = "t".repeat(MAX_GAP_TEXT_CHARS - frame);

    expect(dependencyGapText([])).toBe("");
    expect(dependencyGapText(["Tide\n\n  tables\r\n\tnow"])).toContain(
      "missing: Tide tables now. Say",
    );
    expect(dependencyGapText([whole])).toHaveLength(MAX_GAP_TEXT_CHARS);
    expect(dependencyGapText([`${whole}u`])).toBe(dependencyGapText([whole]));
    const many = dependencyGapText(Array.from({ length: 9 }, () => "<a".repeat(200)));
    expect(many.length).toBeLessThanOrEqual(MAX_GAP_TEXT_CHARS);
    expect(many).toContain("&lt;a&lt;a");
    expect(many).not.toContain("<");
    expect(many.endsWith(". Say what stays unknown because of that.")).toBe(true);
  });

  it("closes a task part whose ending would let the redaction swallow the next one", () => {
    for (const part of [
      "Check the token:",
      "password= ",
      "Send a bearer",
      "token: Basic",
      "api key: Token",
      "secret: DIGEST",
    ]) {
      expect(redactSensitiveText(`${closedTaskPart(part)}\n\nNext`)).toMatch(/\n\nNext$/);
    }
    for (const part of ["Rotate the subtoken", "Read the notes "]) {
      expect(closedTaskPart(part)).toBe(part);
    }
  });

  const scarce = (
    plan: ReturnType<typeof researchPlan>,
    gatherRounds: number,
    roundsUsed?: number,
    waveSize = 3,
  ) => {
    const limits = budgetLimits(plan);
    const owner = new ResearchBudgetOwner(
      { ...limits, modelRoundsTotal: limits.finalizationReserveRounds + gatherRounds },
      () => 0,
      plan.branches.length,
    );
    owner.open(null);
    const log: string[] = [];
    const child: BranchRunner = {
      path: "sub-agent",
      run: async (work) => {
        log.push(work.workId);
        return finding;
      },
      ...(roundsUsed
        ? { usage: () => ({ modelRounds: roundsUsed, searches: 1, evidenceItems: 0 }) }
        : {}),
    };
    const scheduler = (
      executions: readonly BranchExecution[] = initialExecutions(plan),
      admit?: (execution: BranchExecution) => boolean,
    ) =>
      new ResearchScheduler({
        plan,
        executions,
        owner,
        runners: { main: child, subAgent: child },
        waveSize,
        signal: new AbortController().signal,
        setTimer: () => () => undefined,
        barrier: async () => undefined,
        ...(admit ? { admit } : {}),
      });
    return { owner, log, scheduler };
  };
  const works = (...branches: number[]) => branches.map((index) => `branch-${index}-gather-1`);

  it("keeps an optional work waiting while a required branch is owed its first attempt", async () => {
    const chain = researchPlan(
      [
        researchBranch(1),
        researchBranch(2, { dependsOn: ["branch-1"] }),
        researchBranch(3, { priority: "optional" }),
      ],
      "balanced",
    );
    const start = initialExecutions(chain);
    const firstDone = [{ ...start[0]!, state: "completed" as const, finding }, ...start.slice(1)];
    const waiting = scarce(chain, 12);
    const gated = waiting.scheduler(firstDone, (entry) => entry.branchId !== "branch-2");
    const left = await gated.run(gatherWorks(chain));

    expect(waiting.log).toEqual([]);
    expect([...gated.held()]).toEqual(works(3));
    expect(waiting.owner.snapshot().closed).toBeNull();
    await waiting.scheduler(left).run(gatherWorks(chain));
    expect(waiting.log).toEqual(works(2));

    const short = scarce(chain, 24);
    await short.scheduler().run(gatherWorks(chain));
    expect(short.log).toEqual(works(1, 2));
    const enough = scarce(chain, 36);
    await enough.scheduler().run(gatherWorks(chain));
    expect(enough.log).toEqual(works(1, 3, 2));

    const idle = researchPlan(
      [...chain.branches, researchBranch(4, { enabled: false })],
      "balanced",
    );
    const free = scarce(idle, 12);
    const failedFirst = [
      { ...start[0]!, state: "failed" as const },
      ...start.slice(1),
      { ...start[1]!, workId: works(4)[0]!, branchId: "branch-4" },
    ];
    await free.scheduler(failedFirst).run(gatherWorks(chain));
    expect(free.log).toEqual(works(3));
    const testing = scarce(chain, 12);
    const tests = ["branch-1", "branch-3"].map((branchId) => ({
      workId: `test-${branchId}`,
      branchId,
      cycle: 2,
      kind: "test" as const,
      task: "T",
    }));
    const untested = tests.map(({ workId, branchId }) => ({ ...start[0]!, workId, branchId }));
    await testing.scheduler(untested, (entry) => entry.branchId === "branch-3").run(tests);
    expect(testing.log).toEqual(["test-branch-3"]);
  });

  it("grants the direct and indirect ancestors of an owed branch although rounds are short", async () => {
    const deep = researchPlan(
      [
        researchBranch(1, { priority: "optional" }),
        researchBranch(2, { priority: "optional" }),
        researchBranch(3, { priority: "optional", dependsOn: ["branch-2"] }),
        researchBranch(4, { dependsOn: ["branch-3"] }),
      ],
      "balanced",
    );
    const run = scarce(deep, 12, 1, 1);
    await run.scheduler().run(gatherWorks(deep));

    expect(run.log).toEqual(works(2, 3, 4, 1));
  });

  it("gives the capacity of one attempt to one of two owed branches ahead of a required retry", async () => {
    const three = researchPlan(
      [researchBranch(1), researchBranch(2), researchBranch(3)],
      "balanced",
    );
    const [first, ...others] = initialExecutions(three);
    const run = scarce(three, 12);
    const executions = await run
      .scheduler([{ ...first!, attempts: 1 }, ...others])
      .run(gatherWorks(three));

    expect(run.log).toEqual(works(2));
    expect(executions.map((entry) => entry.state)).toEqual(["pending", "completed", "pending"]);
  });

  it("runs the works one at a time on the main path when no sub-agent runner exists", async () => {
    const two = researchPlan([researchBranch(1), researchBranch(2)], "balanced", {
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    const owner = new ResearchBudgetOwner(budgetLimits(two), () => 0, 2);
    owner.open(null);
    let active = 0;
    let peak = 0;
    const main: BranchRunner = {
      path: "main",
      run: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await settle();
        active -= 1;
        return finding;
      },
    };
    const executions = await schedulerFor(two, owner, { main }, 2).run(gatherWorks(two));

    expect(peak).toBe(1);
    expect(executions.map((entry) => entry.path)).toEqual(["main", "main"]);
  });

  it("never saves an open allocation for a work that is not running when another candidate is out of attempts", async () => {
    const two = researchPlan([researchBranch(1), researchBranch(2)], "balanced", {
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    const owner = new ResearchBudgetOwner(budgetLimits(two), () => 0, 2);
    owner.open(null);
    for (let attempt = 0; attempt < budgetLimits(two).attemptsPerBranch; attempt += 1) {
      const used = owner.allocate(`old-${attempt}`, "branch-2", "branch-2");
      if (used.ok) owner.settle(used.allocation, { modelRounds: 1, searches: 1, evidenceItems: 0 });
    }
    const orphans: string[] = [];
    const child: BranchRunner = { path: "sub-agent", run: () => Promise.resolve(finding) };
    const executions = await schedulerFor(
      two,
      owner,
      { main: child, subAgent: child },
      2,
      async (saved) => {
        for (const open of owner.snapshot().openAllocations) {
          const entry = saved.find((candidate) => candidate.workId === open.workId);
          if (entry?.state !== "running") orphans.push(open.workId);
        }
      },
    ).run(gatherWorks(two));

    expect(orphans).toEqual([]);
    expect(executions.map((entry) => [entry.state, entry.attempts])).toEqual([
      ["completed", 1],
      ["failed", 0],
    ]);
  });

  it("starts tests of different branches together and waits to reuse an active branch session", async () => {
    const two = researchPlan([researchBranch(1), researchBranch(2)], "balanced");
    const owner = new ResearchBudgetOwner(budgetLimits(two), () => 0, 2);
    owner.open(null);
    const works: ResearchWork[] = [
      { workId: "t-1", branchId: "branch-1", cycle: 2, kind: "test", task: "T" },
      { workId: "t-2", branchId: "branch-1", cycle: 2, kind: "test", task: "T" },
      { workId: "t-3", branchId: "branch-2", cycle: 2, kind: "test", task: "T" },
    ];
    const initial = initialExecutions(two);
    const executions = works.map(({ workId, branchId }): BranchExecution => ({
      ...initial.find((entry) => entry.branchId === branchId)!,
      workId,
    }));
    const first = deferred<void>();
    const other = deferred<void>();
    const started: string[] = [];
    const active = new Set<string>();
    const released: string[] = [];
    const child: BranchRunner = {
      path: "sub-agent",
      run: async ({ branchId, workId }) => {
        started.push(workId);
        if (active.has(branchId)) throw new UnusableBranchSessionError(branchId);
        active.add(branchId);
        if (workId === "t-1") await first.promise;
        if (workId === "t-3") await other.promise;
        active.delete(branchId);
        return finding;
      },
      usage: () => ({ modelRounds: 1, searches: 1, evidenceItems: 0 }),
    };
    const running = new ResearchScheduler({
      plan: two,
      executions,
      owner,
      runners: { main: child, subAgent: child, releaseSession: (id) => released.push(id) },
      waveSize: 3,
      signal: new AbortController().signal,
      setTimer: () => () => undefined,
      barrier: async () => undefined,
    }).run(works);

    await settle();
    const firstWave = [...started];
    other.resolve();
    await settle();
    const whileFirstIsRunning = [...started];
    first.resolve();
    const results = await running;

    expect(firstWave).toEqual(["t-1", "t-3"]);
    expect(whileFirstIsRunning).toEqual(firstWave);
    expect(started).toEqual(["t-1", "t-3", "t-2"]);
    expect(released).toEqual([]);
    expect(results.map((entry) => entry.state)).toEqual(Array(3).fill("completed"));
  });

  it("keeps every barrier of a retried test work valid, counting its attempts apart from the branch gather", async () => {
    const one = researchPlan([researchBranch(1)], "balanced", {
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    const owner = new ResearchBudgetOwner(budgetLimits(one), () => 0, 1);
    owner.open(null);
    const gathered = owner.allocate("branch-1-gather-1", "branch-1");
    if (gathered.ok)
      owner.settle(gathered.allocation, { modelRounds: 1, searches: 1, evidenceItems: 0 });
    const gather: BranchExecution = {
      ...initialExecutions(one)[0]!,
      state: "completed",
      path: "main",
      attempts: 1,
      finding,
    };
    const testExecution: BranchExecution = {
      ...gather,
      workId: "t-1",
      state: "pending",
      attempts: 0,
      finding: null,
    };
    const invalid: string[] = [];
    let calls = 0;
    const child: BranchRunner = {
      path: "sub-agent",
      run: () => (++calls === 1 ? Promise.reject(new Error("failed")) : Promise.resolve(finding)),
      usage: () => ({ modelRounds: 1, searches: 1, evidenceItems: 0 }),
    };
    const executions = await new ResearchScheduler({
      plan: one,
      executions: [gather, testExecution],
      owner,
      runners: { main: child, subAgent: child },
      waveSize: 1,
      signal: new AbortController().signal,
      setTimer: () => () => undefined,
      barrier: async (saved) => {
        const consistent = executionConsistent(
          one,
          [gather],
          {},
          owner.snapshot(),
          null,
          [],
          saved.filter((entry) => entry.workId === "t-1"),
        );
        if (!consistent)
          invalid.push(saved.map((entry) => `${entry.workId}:${entry.attempts}`).join());
      },
    }).run([{ workId: "t-1", branchId: "branch-1", cycle: 2, kind: "test", task: "T" }]);

    expect(executions.at(-1)).toMatchObject({ workId: "t-1", state: "completed", attempts: 2 });
    expect(owner.snapshot().attemptsByBranch).toEqual({ "branch-1": 1, "t-1": 2 });
    expect(invalid).toEqual([]);
  });

  it.each([
    ["renews the session once and charges the allocation once", 1, "completed", 2],
    [
      "stops renewing a session that is refused again and fails the attempt normally",
      100,
      "failed",
      4,
    ],
  ])("%s", async (_name, refusals, state, runs) => {
    const one = researchPlan([researchBranch(1)], "balanced", {
      approvedAt: "2026-01-01T00:00:00.000Z",
    });
    const owner = new ResearchBudgetOwner(budgetLimits(one), () => 0, 1);
    owner.open(null);
    const released: string[] = [];
    let calls = 0;
    const child: BranchRunner = {
      path: "sub-agent",
      run: () => {
        calls += 1;
        return calls <= refusals
          ? Promise.reject(new UnusableBranchSessionError("s-1"))
          : Promise.resolve(finding);
      },
      usage: () => ({ modelRounds: 3, searches: 1, evidenceItems: 0 }),
    };
    const executions = await schedulerFor(
      one,
      owner,
      {
        main: { path: "main", run: () => Promise.reject(new Error("unused")) },
        subAgent: child,
        releaseSession: (branchId) => released.push(branchId),
      },
      1,
    ).run(gatherWorks(one));

    expect(executions[0]).toMatchObject({ state, path: "sub-agent" });
    expect(calls).toBe(runs);
    expect(released).toEqual(Array(refusals === 1 ? 1 : 2).fill("branch-1"));
    if (state === "completed") {
      expect(executions[0]!.attempts).toBe(1);
      expect(owner.snapshot().consumed).toMatchObject({ branchAttempts: 1, modelRounds: 3 });
    }
  });

  it.each([
    ["a user stop rethrows", false],
    ["a user stop after an exhaustion closure ends the run", true],
  ])(
    "abandons a child that never settles after the abort, charges its allocation: %s",
    async (_case, exhausted) => {
      const single = researchPlan([researchBranch(1)], "balanced", {
        approvedAt: "2026-01-01T00:00:00.000Z",
      });
      const owner = new ResearchBudgetOwner(single.limits, () => 0, 1);
      owner.open(null);
      const stop = new AbortController();
      const child: BranchRunner = {
        path: "sub-agent",
        run: () => {
          if (exhausted) owner.close("exhausted", "searches");
          stop.abort(new DOMException("Stopped", "AbortError"));
          return new Promise(() => undefined);
        },
      };
      const scheduler = new ResearchScheduler({
        plan: single,
        executions: initialExecutions(single),
        owner,
        runners: { main: child, subAgent: child },
        waveSize: 1,
        signal: stop.signal,
        setTimer: (delayMs, callback) => {
          const handle = setTimeout(callback, delayMs);
          return () => clearTimeout(handle);
        },
        barrier: async () => undefined,
      });
      const outcome = await runPastDeadline(STOP_SETTLE_MS, () =>
        scheduler
          .run([
            {
              workId: "branch-1-gather-1",
              branchId: "branch-1",
              cycle: 1,
              kind: "gather",
              task: "T",
            },
          ])
          .catch((error: unknown) => error),
      );
      await scheduler.drain();

      expect(outcome instanceof DOMException).toBe(!exhausted);
      const snapshot = owner.snapshot();
      expect(snapshot.openAllocations).toEqual([]);
      expect(snapshot.consumed.modelRounds).toBe(single.limits.modelRoundsPerAttempt);
    },
  );

  it("refuses a mapped session that the chat lists as stopped without contacting it", async () => {
    const calls: string[] = [];
    const delegator = new Proxy({} as SubAgentDelegator, {
      get: (_target, name) => () => {
        calls.push(String(name));
        return Promise.reject(new Error("unexpected"));
      },
    });
    const runner = new SubAgentBranchRunner({
      branches: [researchBranch(1)],
      delegator: () => delegator,
      resolver: { resolve: () => Promise.reject(new Error("unused")) },
      sessionOf: () => "s-1",
      listSessions: async () => [
        { sessionId: "s-1", title: "B", state: "stopped", lastRunId: "r-1", attempt: 1 },
      ],
    });
    const work = {
      workId: "w-1",
      branchId: "branch-1",
      cycle: 1,
      kind: "gather" as const,
      task: "T",
    };
    const allocation = {
      workId: "w-1",
      branchId: "branch-1",
      attempt: 1,
      modelRounds: 3,
      searches: 1,
    };

    await expect(runner.run(work, allocation, new AbortController().signal)).rejects.toBeInstanceOf(
      UnusableBranchSessionError,
    );
    expect(calls).toEqual([]);
  });

  it.each([
    ["counts the search calls the child reported", { searchCalls: 2 }, 2],
    ["falls back to every tool call for a child stored without a search count", {}, 3],
  ])(
    "%s and the documents it opened as the fetches of its attempt",
    async (_name, extra, searches) => {
      const toolCounts = { search_web: 2, fetch_web_page: 1 };
      const run = runSummary("r-1", "s-1", {
        usage: {
          requestCount: 1,
          modelRounds: 2,
          toolCalls: 3,
          toolCounts,
          durationMs: 1,
          source: "provider",
          ...extra,
        },
      });
      const delegator = {
        create: async () => ({ subAgentSessionId: "s-1" }),
        run: async () => ({ sessionId: "s-1", runId: "r-1" }),
        getResult: async () => ({
          state: "completed",
          resultRevision: 1,
          outcome: {
            run,
            answerText: `Opened [chunk-1] and heard [chunk-2].${" x".repeat(15_000)}\n\nKEY CLAIMS\n- Opened [chunk-1]`,
            importId: "import-1",
            ...(searches === 2
              ? {
                  unreadWebEvidence: {
                    count: 36,
                    urls: ["https://e.test/trimmed?secret=fake-child-key", "https://e.test/cited"],
                  },
                }
              : {}),
            evidence: ["chunk-1", "chunk-2"].map((id) => ({
              conversationEvidenceId: id,
              conversationRevisionId: `${id}:revision-1`,
            })),
          },
        }),
      } as unknown as SubAgentDelegator;
      const call = (tool: "fetch_web_page" | "search_web") => ({ callId: "c", tool });
      const runner = new SubAgentBranchRunner({
        branches: [researchBranch(1)],
        delegator: () => delegator,
        resolver: {
          resolve: async () => ({
            evidence: [
              retrieved("chunk-1", webSource("https://e.test/opened"), "A"),
              retrieved(
                "chunk-3",
                webSource("https://e.test/uncited?password=fake-imported-key"),
                "C",
              ),
              retrieved("chunk-2", webSource("https://e.test/cited"), "B"),
            ],
            citations: [],
            provenance: [
              { evidenceId: "chunk-1", calls: [call("fetch_web_page")] },
              { evidenceId: "chunk-3", calls: [call("search_web")] },
              { evidenceId: "chunk-2", calls: [call("search_web")] },
            ],
          }),
        },
        sessionOf: () => null,
      });
      const work = {
        workId: "w-1",
        branchId: "branch-1",
        cycle: 1,
        kind: "gather" as const,
        task: "T",
      };
      const allocation = {
        workId: "w-1",
        branchId: "branch-1",
        attempt: 1,
        modelRounds: 3,
        searches: 3,
      };

      const finding = await runner.run(work, allocation, new AbortController().signal);

      expect(finding.unreadSources).toEqual(
        searches === 2
          ? [
              "https://e.test/cited",
              "https://e.test/trimmed?secret=%5Bredacted%5D",
              "https://e.test/uncited?password=%5Bredacted%5D",
            ]
          : ["https://e.test/cited", "https://e.test/uncited?password=%5Bredacted%5D"],
      );
      expect(finding.unreadSourceCount).toBe(searches === 2 ? 36 : 2);
      expect(finding.claims).toEqual([
        { text: "Opened", citationTokens: ["chunk-1:revision-1"], quote: null },
      ]);
      expect(runner.usage("w-1")).toEqual({
        modelRounds: 2,
        searches,
        evidenceItems: 0,
        fetches: 1,
        sources: 2,
        toolCounts,
      });
    },
  );

  it("reports the child's import outcome and evidence count after a failed import", async () => {
    const run = runSummary("r-1", "s-1", { status: "failed", evidenceCount: 2 });
    const delegator = {
      create: async () => ({ subAgentSessionId: "s-1" }),
      run: async () => ({ sessionId: "s-1", runId: "r-1" }),
      getResult: async () => ({
        state: "failed",
        resultRevision: 1,
        run,
        error: { code: "import-failed", message: "Import failed." },
      }),
    } as unknown as SubAgentDelegator;
    const runner = new SubAgentBranchRunner({
      branches: [researchBranch(1)],
      delegator: () => delegator,
      resolver: { resolve: () => Promise.reject(new Error("unused")) },
      sessionOf: () => null,
    });
    const work = {
      workId: "w-1",
      branchId: "branch-1",
      cycle: 1,
      kind: "gather" as const,
      task: "T",
    };
    const allocation = {
      workId: "w-1",
      branchId: "branch-1",
      attempt: 1,
      modelRounds: 3,
      searches: 1,
    };

    await expect(runner.run(work, allocation, new AbortController().signal)).rejects.toThrow(
      "The child session failed: Import failed.",
    );
    expect(runner.childRun("w-1")).toEqual({ outcome: "import-failed", evidenceCount: 2 });
  });
});
