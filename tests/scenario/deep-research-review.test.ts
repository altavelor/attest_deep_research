import type { ResearchRequest, ResearchStreamEvent } from "@application/contracts/research";
import { ResearchReviewService } from "@application/use-cases/research/deep-research";
import type { BranchRunner } from "@application/use-cases/research/deep-research/branchRunner";
import type { ReportSynthesisService } from "@application/use-cases/research/deep-research/ReportSynthesisService";
import { runResearch } from "@application/use-cases/research/deep-research/researchRun";
import {
  ENGLISH_RESEARCH_LABELS,
  applyPlanProposal,
  emptyBudgetState,
  initialPlanReview,
  nextResearchSection,
  validateResearchSection,
  type ResearchBranch,
  type ResearchPlanMode,
  type ResearchState,
} from "@core/research/deepResearch";
import { collectAsync } from "../support/async";
import {
  BranchModelRounds,
  MemoryResearchState,
  REVIEW_QUOTE,
  ResearchRegistry,
  ReviewModel,
  deepResearchService,
  researchBranch,
  reviewReply,
  reviewStep,
  reviewableResearch,
} from "../support/deepResearch";
import { markdownSource, retrieved } from "../support/factories";
import { FakeRetriever } from "../support/researchFakes";

const NOW = "2026-01-01T01:00:00.000Z";
const LEVELS = [researchBranch(1), researchBranch(2, { dependsOn: ["branch-1"] })];

const approved = (branches: readonly ResearchBranch[] = LEVELS) => reviewableResearch(branches);

function stored(state: ResearchState): ResearchState {
  const section = JSON.parse(JSON.stringify(nextResearchSection(null, state)));
  const read = validateResearchSection(section);
  if (!read.ok) throw new Error(`${state.phase}: ${read.message}`);
  return read.value.active!;
}

function chatTurn(
  state: ResearchState,
  model: ReviewModel,
  registry = new ResearchRegistry(),
  request: Partial<ResearchRequest> = {},
) {
  const port = new MemoryResearchState();
  port.commits.push(state);
  const rounds = new BranchModelRounds();
  rounds.closing = (_task, id) => `\n\nKEY CLAIMS\n- The moon matters [${id}] || "${REVIEW_QUOTE}"`;
  const events = collectAsync(
    deepResearchService(model, {
      retriever: new FakeRetriever({
        chunks: [retrieved("chunk-tides-1", markdownSource("Notes/tides.md"), REVIEW_QUOTE)],
        citations: [],
        usedFallback: false,
      }),
      modelRound: rounds,
      now: () => new Date(NOW),
    }).answer({
      question: "Continue",
      mode: "deep-research",
      researchState: port,
      research: { type: "continue", researchId: state.researchId },
      finalizeAnswer: registry.finalizeAnswer,
      resolveEvidence: registry.resolveEvidence,
      ...request,
    }),
  );
  return { port, rounds, events };
}

const decision = (state: ResearchState, payload: unknown): Partial<ResearchRequest> => ({
  question: "Decide",
  researchPlanModeOf: () => "propose",
  research: {
    type: "decision",
    decision: {
      researchId: state.researchId,
      decisionId: state.pending!.decisionId,
      expectedRevision: state.revision,
      payload,
    },
  },
});

async function pausedOnProposal() {
  const registry = new ResearchRegistry();
  const model = new ReviewModel([reviewReply(reviewStep("branch-1"))]);
  const run = chatTurn(approved(), model, registry, {
    researchPlanModeOf: () => "propose",
    chatHistory: [{ role: "user", content: "Earlier talk" }],
  });
  const events = await run.events;
  return { ...run, events, model, registry, paused: stored(run.port.commits.at(-1)!) };
}

interface Gathering {
  replies?: string[];
  mode?: () => ResearchPlanMode;
  failing?: string[];
  onRun?: (branchId: string) => void;
  signal?: AbortSignal;
  model?: ReviewModel;
  resolveEvidence?: () => never[];
}

function gather(state: ResearchState, options: Gathering = {}) {
  const log: string[] = [];
  const port = new MemoryResearchState();
  const failing = new Set(options.failing);
  let failed = false;
  const runner: BranchRunner = {
    path: "main",
    run: async (work) => {
      log.push(work.branchId);
      options.onRun?.(work.branchId);
      failed = failing.delete(work.branchId);
      if (failed) throw new Error("No luck.");
      return {
        text: "Found [s1r1].",
        citationTokens: ["s1r1"],
        partial: false,
        claims: [{ text: "The moon matters", citationTokens: ["s1r1"], quote: REVIEW_QUOTE }],
      };
    },
    usage: () => (failed ? null : { modelRounds: 1, searches: 1, evidenceItems: 0 }),
  };
  const model =
    options.model ?? new ReviewModel([...(options.replies ?? [])], () => log.push("review"));
  const result = runResearch(state, {
    port,
    runner,
    synthesis: {
      draft: async () => ({ raw: "Report", cut: false }),
      finalize: () => ({ markdown: "Report", removedTokens: 0 }),
    } as unknown as ReportSynthesisService,
    labels: ENGLISH_RESEARCH_LABELS,
    planReview: {
      mode: options.mode ?? (() => "propose"),
      createService: (calls) =>
        new ResearchReviewService({ chatModel: model, model: "model", chatOptions: {}, ...calls }),
    },
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.resolveEvidence ? { resolveEvidence: options.resolveEvidence } : {}),
    now: () => new Date(NOW),
    setTimer: () => () => undefined,
    createId: (prefix) => `${prefix}-1`,
    onState: stored,
    onStatus: () => undefined,
  });
  return { log, port, result };
}

const grants = (commits: readonly ResearchState[]) => [
  ...new Set(
    commits.flatMap((state) =>
      (state.budget?.openAllocations ?? []).map(
        (entry) =>
          `${entry.branchId}#${entry.attempt}:${entry.searches}${entry.reserved ? " reserved" : ""}`,
      ),
    ),
  ),
];

const eventTrace = (events: readonly ResearchStreamEvent[]) =>
  events.flatMap((event) => {
    if (event.type === "status") return [event.message];
    if (event.type === "research") return [`research ${event.reference.revision}`];
    return event.type === "delta" || event.type === "complete" ? [event.type] : [];
  });

const commitTrace = (commits: readonly ResearchState[]) =>
  commits.slice(1).map((state) => {
    const open = state.budget?.openAllocations.map((entry) => entry.searches) ?? [];
    const executions = state.executions.map((entry) => entry.state).join(" ");
    return `${state.phase}: ${executions} [${open.join(" ")}]`;
  });

describe("deep research plan review", () => {
  it("gathers a strict research in the order of a research without reviews, holding the reserve only while gathering", async () => {
    const model = new ReviewModel();
    const question = `${"q".repeat(970)} "token": "${"fake-token ".repeat(12)}"`;
    const run = chatTurn({ ...approved(), question }, model);
    const events = await run.events;

    expect(run.rounds.tasks[0]).toContain('"token": "[redacted]"');
    expect(run.rounds.tasks[0]).not.toContain("fake-token");
    expect(commitTrace(run.port.commits)).toEqual([
      "gathering: pending pending []",
      "gathering: running pending [24]",
      "gathering: completed pending []",
      "gathering: completed running [24]",
      "gathering: completed completed []",
      "synthesizing: completed completed []",
      "reviewing: completed completed []",
      "reviewing: completed completed []",
      "completed: completed completed []",
    ]);
    expect(eventTrace(events)).toEqual([
      "research 3",
      "research 4",
      "Researching: Branch 1",
      "research 5",
      "research 6",
      "Researching: Branch 2",
      "research 7",
      "research 8",
      "Writing the research report…",
      "research 9",
      "research 10",
      "research 11",
      "research 11",
      "delta",
      "complete",
    ]);
    expect(model.reviews).toHaveLength(0);
  });

  it("pauses after the first level with a proposal that survives a reload and only a decision answers", async () => {
    const run = await pausedOnProposal();

    expect(run.paused).toMatchObject({
      phase: "gathering",
      pending: { kind: "plan-review", artifactRevision: 1 },
      review: {
        reviewedLevel: 0,
        rounds: 1,
        proposal: {
          add: [{ branch: { branchId: "branch-3" }, evidence: { sites: ["Notes/tides.md"] } }],
        },
      },
      executions: [{ state: "completed" }, { state: "pending", attempts: 0 }],
    });
    expect(run.events.at(-1)).toMatchObject({
      answer: { answer: "The research proposes 1 plan change(s) for your decision." },
    });
    expect(run.model.reviews[0]!.messages).toHaveLength(2);
    const typed = chatTurn(run.paused, run.model, run.registry, {
      question: "Add it",
      research: undefined,
    });
    await expect(typed.events).rejects.toMatchObject({ details: { reason: "research-active" } });
  });

  it("preserves a saved wait-only link when reloading and applying a proposal", async () => {
    const { paused } = await pausedOnProposal();
    const proposal = paused.review!.proposal!;
    const step = proposal.add[0]!;
    const links = { dependsOn: ["branch-1", "branch-2"], handoffFrom: ["branch-1"] };
    const reloaded = stored({
      ...paused,
      review: {
        ...paused.review!,
        proposal: { ...proposal, add: [{ ...step, branch: { ...step.branch, ...links } }] },
      },
    });

    expect(reloaded.review!.proposal!.add[0]!.branch).toMatchObject(links);
    const applied = applyPlanProposal(
      reloaded,
      { add: ["branch-3"], cancel: [] },
      NOW,
      ENGLISH_RESEARCH_LABELS,
    );
    if (!applied.ok) throw new Error(applied.message);
    expect(
      applied.state.plan!.branches.find(({ branchId }) => branchId === "branch-3"),
    ).toMatchObject(links);
  });

  it("applies the decided choice without asking about that level again", async () => {
    const { paused, registry } = await pausedOnProposal();
    const model = new ReviewModel();
    const accepted = chatTurn(
      paused,
      model,
      registry,
      decision(paused, { add: ["branch-3"], cancel: [] }),
    );
    await accepted.events;
    const final = accepted.port.commits.at(-1)!;

    expect(accepted.port.commits[1]).toMatchObject({ pending: null, review: { proposal: null } });
    expect(final).toMatchObject({ phase: "completed", review: { reviewedLevel: 1, rounds: 2 } });
    expect(model.reviews).toHaveLength(1);
    expect(accepted.rounds.tasks.find((task) => task.includes("solar tide"))).toContain(
      "{{prior 1}}",
    );
    expect(grants(accepted.port.commits)).toContain("branch-3#1:6 reserved");

    const rejected = chatTurn(
      paused,
      new ReviewModel(),
      registry,
      decision(paused, { add: [], cancel: [] }),
    );
    await rejected.events;
    expect(rejected.port.commits.at(-1)!.executions.map((entry) => entry.branchId)).toEqual([
      "branch-1",
      "branch-2",
    ]);
    expect(rejected.rounds.tasks).toHaveLength(1);
    const malformed = chatTurn(paused, model, registry, decision(paused, { add: ["branch-3"] }));
    await expect(malformed.events).rejects.toThrow("The decision is malformed.");
    expect(malformed.port.commits).toHaveLength(1);

    const aged = { ...paused, plan: { ...paused.plan!, approvedAt: "2025-12-01T00:00:00.000Z" } };
    const old = chatTurn(aged, model, registry, decision(aged, { add: ["branch-3"], cancel: [] }));
    expect((await old.events).at(-1)).toMatchObject({
      answer: { answer: ENGLISH_RESEARCH_LABELS.turnPlanStale },
    });
    expect(stored(old.port.commits.at(-1)!)).toMatchObject({
      pending: { kind: "stale-plan" },
      plan: { revision: 2 },
    });
    expect(old.rounds.tasks).toEqual([]);
  });

  it("adds the proposed steps itself in auto mode and writes the report in the same turn", async () => {
    const model = new ReviewModel([reviewReply(reviewStep("branch-1"))]);
    const run = chatTurn(approved(), model, new ResearchRegistry(), {
      researchPlanModeOf: () => "auto",
    });
    const events = await run.events;
    const final = run.port.commits.at(-1)!;

    expect(final).toMatchObject({ phase: "completed", pending: null, plan: { revision: 2 } });
    expect(final.plan!.branches.map((branch) => branch.branchId)).toEqual([
      "branch-1",
      "branch-2",
      "branch-3",
    ]);
    expect(final.executions.map((entry) => entry.state)).toEqual(Array(3).fill("completed"));
    expect(run.port.commits.filter((state) => state.pending !== null).length).toBe(1);
    expect(events.filter((event) => event.type === "complete")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      answer: { answer: expect.not.stringContaining("proposes") },
    });
    expect(eventTrace(events)).toContain(`research ${final.revision}`);

    const at = run.port.commits.findIndex((state) => state.pending?.kind === "plan-review");
    expect(run.port.commits[at + 1]!.plan!.revision).toBe(2);
    expect(run.port.expectedRevisions[at]).toBe(run.port.commits[at]!.revision);
  });

  it("stops proposing in auto mode after the reviews of the preset and fills a plan of 24 branches", async () => {
    const branches = Array.from({ length: 21 }, (_, index) =>
      researchBranch(index + 1, {
        enabled: index < 12,
        ...(index > 0 && index < 3 ? { dependsOn: [`branch-${index}`] } : {}),
      }),
    );
    const step = reviewReply(reviewStep("branch-1"));
    const model = new ReviewModel([step, step, step, step]);
    const run = chatTurn(reviewableResearch(branches, "thorough"), model, new ResearchRegistry(), {
      researchPlanModeOf: () => "auto",
    });
    await run.events;
    const final = run.port.commits.at(-1)!;

    expect(model.reviews).toHaveLength(3);
    expect(final).toMatchObject({ phase: "completed", review: { rounds: 3, proposal: null } });
    expect(final.plan!.branches).toHaveLength(24);
    expect(final.plan!.branches.filter((branch) => branch.origin === "review")).toHaveLength(3);
    expect(final.executions.filter((entry) => entry.state === "completed")).toHaveLength(15);
  });

  it("leaves a proposal pending in auto mode when it may send notes to the web, the mode changed or the turn was stopped", async () => {
    const reply = () => new ReviewModel([reviewReply(reviewStep("branch-1"))]);
    const answerOf = (events: readonly ResearchStreamEvent[]) =>
      events.at(-1) as { answer: { answer: string } };

    const branches = [researchBranch(1, { sourceScope: "indexAndWeb" }), LEVELS[1]!];
    const notes = chatTurn(approved(branches), reply(), new ResearchRegistry(), {
      researchPlanModeOf: () => "auto",
    });
    const events = await notes.events;
    expect(notes.port.commits.at(-1)).toMatchObject({
      pending: { kind: "plan-review" },
      plan: { revision: 1 },
      review: { proposal: { add: [{ mayCarryNotes: true }] } },
    });
    expect(answerOf(events).answer.answer).toBe(
      "The research proposes 1 plan change(s) for your decision.",
    );

    let mode: ResearchPlanMode = "auto";
    const switched = chatTurn(
      approved(),
      new ReviewModel([reviewReply(reviewStep("branch-1"))], () => (mode = "propose")),
      new ResearchRegistry(),
      { researchPlanModeOf: () => mode },
    );
    await switched.events;
    expect(switched.port.commits.at(-1)).toMatchObject({
      pending: { kind: "plan-review" },
      plan: { revision: 1 },
    });

    const stop = new AbortController();
    const stopped = chatTurn(approved(), reply(), new ResearchRegistry(), {
      signal: stop.signal,
      researchPlanModeOf: () => {
        if (stopped.port.commits.at(-1)?.pending) stop.abort();
        return "auto";
      },
    });
    await expect(stopped.events).rejects.toMatchObject({ name: "AbortError" });
    expect(stopped.port.commits.at(-1)).toMatchObject({
      pending: { kind: "plan-review" },
      plan: { revision: 1 },
    });
  });

  it("obeys a mode switched while a level runs or after it was held back", async () => {
    let mode: ResearchPlanMode = "strict";
    const gated = gather(approved(), { mode: () => mode, onRun: () => (mode = "propose") });
    await gated.result;
    expect(gated.log).toEqual(["branch-1", "review", "branch-2", "review"]);

    mode = "propose";
    const opened = gather(approved(), { mode: () => mode, onRun: () => (mode = "strict") });
    await opened.result;
    expect(opened.log).toEqual(["branch-1", "branch-2"]);

    mode = "propose";
    let started = false;
    const reopened = gather(approved(), {
      mode: () => {
        if (started) queueMicrotask(() => (mode = "strict"));
        return mode;
      },
      onRun: () => (started = true),
    });
    await reopened.result;
    expect(reopened.log).toEqual(["branch-1", "branch-2"]);

    mode = "strict";
    const budget = emptyBudgetState();
    const released = gather(
      { ...approved(), budget: { ...budget, consumed: { ...budget.consumed, searches: 48 } } },
      { mode: () => mode, onRun: () => (mode = "propose") },
    );
    await released.result;
    expect(released.log).toEqual(["branch-1", "branch-2"]);
  });

  it("drops the proposal of a review the user switched to strict while the model replied", async () => {
    let mode: ResearchPlanMode = "propose";
    const model = new ReviewModel([reviewReply(reviewStep("branch-1"))], () => (mode = "strict"));
    const run = gather(approved(), { mode: () => mode, model });
    const { state } = await run.result;

    expect(run.log).toEqual(["branch-1", "branch-2"]);
    expect(state).toMatchObject({
      phase: "completed",
      pending: null,
      review: { reviewedLevel: 0, rounds: 1, proposal: null },
    });
  });

  it("reviews around a retry the reserve defers, runs the review steps from it and retries after the release", async () => {
    const branches = [
      researchBranch(1),
      researchBranch(2),
      researchBranch(3, { dependsOn: ["branch-2"] }),
      researchBranch(4, {
        priority: "optional",
        origin: "review",
        dependsOn: ["branch-1"],
        handoffFrom: ["branch-1"],
      }),
    ];
    const budget = emptyBudgetState();
    const first = gather(
      {
        ...approved(branches),
        budget: { ...budget, consumed: { ...budget.consumed, searches: 31 } },
      },
      { failing: ["branch-2"], replies: ["{}", reviewReply(reviewStep("branch-4"))] },
    );
    const paused = (await first.result).state;

    expect(first.log).toEqual(["branch-1", "branch-2", "review", "branch-4", "review"]);
    expect(paused.review).toMatchObject({ reviewedLevel: 1, rounds: 2 });
    const accepted = applyPlanProposal(
      paused,
      { add: ["branch-5"], cancel: [] },
      NOW,
      ENGLISH_RESEARCH_LABELS,
    );
    if (!accepted.ok) throw new Error(accepted.message);
    const second = gather(accepted.state);
    const { state } = await second.result;

    expect(second.log).toEqual(["branch-5", "branch-2", "branch-3"]);
    expect(grants([...first.port.commits, ...second.port.commits])).toEqual([
      "branch-1#1:16",
      "branch-2#1:16",
      "branch-4#1:6 reserved",
      "branch-5#1:6 reserved",
      "branch-2#2:10",
      "branch-3#1:9",
    ]);
    expect(state.executions.map((entry) => entry.state)).toEqual(Array(5).fill("completed"));
  });

  it("counts a level with held work as finished, keeping the reserve, so the owed branch of the next one runs", async () => {
    const branches = [
      researchBranch(1),
      researchBranch(2, { priority: "optional" }),
      researchBranch(3, { dependsOn: ["branch-1"] }),
    ];
    const budget = emptyBudgetState();
    const run = gather({
      ...approved(branches),
      budget: { ...budget, consumed: { ...budget.consumed, modelRounds: 107 } },
    });
    await run.result;

    expect(run.log).toEqual(["branch-1", "review", "branch-3", "branch-2", "review"]);
    expect(grants(run.port.commits)).toEqual(["branch-1#1:16", "branch-3#1:16", "branch-2#1:16"]);
  });

  it("opens the gate when no review can follow, with the reviews or the searches used up", async () => {
    const used = gather({ ...approved(), review: { ...initialPlanReview(), rounds: 2 } });
    await used.result;
    expect(used.log).toEqual(["branch-1", "branch-2"]);

    const budget = emptyBudgetState();
    const run = gather({
      ...approved(),
      budget: {
        ...budget,
        consumed: { ...budget.consumed, searches: 59 },
        reserveUsed: { searches: 12, modelRounds: 0 },
      },
    });
    const { state, report } = await run.result;

    expect(run.log).toEqual(["branch-1"]);
    expect(state.budget!.closed).toEqual({ reason: "exhausted", dimension: "searches" });
    expect(report!.stopReason).toBe("The research budget is exhausted (searches).");
  });

  it("neither reviews nor holds a reserve once a research is past gathering", async () => {
    const discovery = {
      hypotheses: [],
      tests: [],
      observations: [],
      cycles: [],
      notes: [],
      executions: [],
      omissions: [],
    };
    const run = gather({ ...approved(), discovery });
    await run.result;
    expect(run.log).toEqual(["branch-1", "branch-2"]);
    expect(grants(run.port.commits)).toEqual(["branch-1#1:30", "branch-2#1:30"]);
  });

  it("stores neither a round nor a level when the user stops a review or the budget closes first", async () => {
    for (const ending of ["reply", "failure", "accepted reply"]) {
      const stop = new AbortController();
      const model = new ReviewModel([reviewReply(reviewStep("branch-1"))], () => {
        if (ending === "accepted reply") return;
        stop.abort();
        if (ending === "failure") throw new Error("Socket closed.");
      });
      const resolveEvidence = (): never[] => {
        if (ending === "accepted reply") stop.abort();
        return [];
      };
      const run = gather(approved(), { model, signal: stop.signal, resolveEvidence });

      await expect(run.result, ending).rejects.toMatchObject({ name: "AbortError" });
      expect(run.port.commits.at(-1)!.review, ending).toEqual(initialPlanReview());
    }

    const open = gather(approved());
    await open.result;
    const levelDone = open.port.commits.find(
      (entry) => entry.executions[0]!.state === "completed",
    )!;
    const closed = { reason: "exhausted", dimension: "searches" } as const;
    const full = gather({ ...levelDone, budget: { ...levelDone.budget!, closed } });
    const { state } = await full.result;
    expect(full.log).toEqual([]);
    expect(state.budget!.closed).toEqual(closed);
    expect(state.review).toEqual(initialPlanReview());

    const strict = gather(
      { ...levelDone, budget: { ...levelDone.budget!, closed } },
      { mode: () => "strict" },
    );
    const states = (research: ResearchState) => research.executions.map((entry) => entry.state);
    expect(states((await strict.result).state)).toEqual(states(levelDone));
    expect(states(levelDone)).toContain("pending");
  });
});
