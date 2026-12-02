import type { ResearchRequest, ResearchStreamEvent } from "@application/contracts/research";
import { ResearchReviewService } from "@application/use-cases/research/deep-research";
import type { BranchRunner } from "@application/use-cases/research/deep-research/branchRunner";
import type { ReportSynthesisService } from "@application/use-cases/research/deep-research/ReportSynthesisService";
import { runResearch } from "@application/use-cases/research/deep-research/researchRun";
import type { ChatModelProvider, ChatRequest, ChatResponseChunk } from "@core/agent";
import {
  ENGLISH_RESEARCH_LABELS,
  applyPlanProposal,
  emptyBudgetState,
  initialExecutions,
  initialPlanReview,
  nextResearchSection,
  validateResearchSection,
  type BranchExecution,
  type ResearchBranch,
  type ResearchPlanMode,
  type ResearchState,
} from "@core/research/deepResearch";
import { collectAsync } from "../support/async";
import {
  BranchModelRounds,
  CitingReportModel,
  MemoryResearchState,
  ResearchRegistry,
  deepResearchService,
  gatheringResearch,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";
import { markdownSource, retrieved, webSource } from "../support/factories";
import { FakeRetriever } from "../support/researchFakes";

const NOW = "2026-01-01T01:00:00.000Z";
const QUOTE = "The moon causes tides.";
const LEVELS = [researchBranch(1), researchBranch(2, { dependsOn: ["branch-1"] })];

const addedStep = (evidence: string, quote = QUOTE, patch: object = {}) => ({
  title: "Check the sun",
  task: "Compare the solar tide",
  reason: "The sun is missing",
  evidence: { branch: evidence, quote },
  objectives: [1],
  ...patch,
});

const reply = (...add: object[]) => JSON.stringify({ add, cancel: [] });

class ReviewModel implements ChatModelProvider {
  readonly reviews: ChatRequest[] = [];
  private readonly report = new CitingReportModel();

  constructor(
    private readonly replies: string[] = [],
    private readonly onReview: () => void = () => undefined,
  ) {}

  async listModels(): Promise<string[]> {
    return ["model"];
  }

  async *streamChat(request: ChatRequest): AsyncIterable<ChatResponseChunk> {
    if (!String(request.messages[0]!.content).startsWith("You review the plan")) {
      yield* this.report.streamChat(request);
      return;
    }
    this.reviews.push(request);
    this.onReview();
    yield { content: this.replies.shift() ?? "{}", isComplete: true };
  }
}

function approved(branches: readonly ResearchBranch[] = LEVELS): ResearchState {
  return {
    ...gatheringResearch(researchPlan(branches, "balanced")),
    review: initialPlanReview(),
  };
}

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
  rounds.closing = (_task, id) => `\n\nKEY CLAIMS\n- The moon matters [${id}] || "${QUOTE}"`;
  const events = collectAsync(
    deepResearchService(model, {
      retriever: new FakeRetriever({
        chunks: [retrieved("chunk-tides-1", markdownSource("Notes/tides.md"), QUOTE)],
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
  const model = new ReviewModel([reply(addedStep("branch-1"))]);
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
        claims: [{ text: "The moon matters", citationTokens: ["s1r1"], quote: QUOTE }],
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
      synthesize: async () => ({ markdown: "Report", removedTokens: 0 }),
    } as unknown as ReportSynthesisService,
    labels: ENGLISH_RESEARCH_LABELS,
    planReview: {
      mode: options.mode ?? (() => "propose"),
      createService: (calls) =>
        new ResearchReviewService({ chatModel: model, model: "model", chatOptions: {}, ...calls }),
    },
    ...(options.signal ? { signal: options.signal } : {}),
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
  it("gathers a strict research in the order of a research without reviews, searching its share outside the reserve", async () => {
    const model = new ReviewModel();
    const run = chatTurn(approved(), model);
    const events = await run.events;

    expect(commitTrace(run.port.commits)).toEqual([
      "gathering: pending pending []",
      "gathering: running pending [24]",
      "gathering: completed pending []",
      "gathering: completed running [24]",
      "gathering: completed completed []",
      "discovering: completed completed []",
      "discovering: completed completed []",
      "synthesizing: completed completed []",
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
      "Testing hypotheses…",
      "research 8",
      "research 9",
      "research 10",
      "Writing the research report…",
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
      { failing: ["branch-2"], replies: ["{}", reply(addedStep("branch-4"))] },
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
    for (const phase of ["gathering", "discovering"] as const) {
      const run = gather({ ...approved(), phase, discovery });
      await run.result;
      expect(run.log, phase).toEqual(["branch-1", "branch-2"]);
      expect(grants(run.port.commits), phase).toEqual(["branch-1#1:30", "branch-2#1:30"]);
    }
  });

  it("stores neither a round nor a level when the user stops during the review", async () => {
    for (const ending of ["reply", "failure"]) {
      const stop = new AbortController();
      const model = new ReviewModel([reply(addedStep("branch-1"))], () => {
        stop.abort();
        if (ending === "failure") throw new Error("Socket closed.");
      });
      const run = gather(approved(), { model, signal: stop.signal });

      await expect(run.result, ending).rejects.toMatchObject({ name: "AbortError" });
      expect(run.port.commits.at(-1)!.review, ending).toEqual(initialPlanReview());
    }
  });
});

describe("research plan review request", () => {
  const claimed = (index: number, token: string, quote: string | null): BranchExecution => ({
    ...initialExecutions(researchPlan([researchBranch(index)]))[0]!,
    state: "completed",
    attempts: 1,
    finding: {
      text: "Found",
      citationTokens: [token],
      partial: false,
      ...(quote
        ? { claims: [{ text: "The moon matters", citationTokens: [token, "n1"], quote }] }
        : {}),
    },
  });
  const webQuote = "Tides <rise> & fall";
  const state = (indexQuote: string | null): ResearchState => ({
    ...approved([researchBranch(1, { sourceScope: "webOnly" }), researchBranch(2)]),
    executions: [claimed(1, "w1", webQuote), claimed(2, "n1", indexQuote)],
  });
  const evidence = [
    retrieved("w1", webSource("https://tides.example.org/a?q=1"), "Web"),
    retrieved("n1", markdownSource("Notes/tides.md"), "Note"),
    retrieved("w2", webSource("https://tides.example.org/b"), "Web"),
  ];
  const review = (
    model: ChatModelProvider,
    spendRound = () => true,
    resolveEvidence = (tokens: readonly string[]) =>
      evidence.filter((chunk) => [...tokens, "w2"].includes(chunk.id)),
  ) =>
    new ResearchReviewService({
      chatModel: model,
      model: "model",
      chatOptions: {},
      resolveEvidence,
      spendRound,
    });

  it("shows claims escaped, names their sites and warns when a web step may carry notes", async () => {
    const escaped = "Tides &lt;rise> &amp; fall";
    const web = addedStep("branch-1", escaped);
    const handed = addedStep("branch-1", escaped, { handoffFrom: ["branch-2"] });
    const flags = async (indexQuote: string | null, ...add: object[]) => {
      const model = new ReviewModel([reply(...add)]);
      const proposal = await review(model).propose(state(indexQuote));
      expect(String(model.reviews[0]!.messages[1]!.content)).toContain(`<quote>${escaped}</quote>`);
      return proposal.add.map((step) => [step.evidence.sites, step.mayCarryNotes]);
    };
    const sites = ["tides.example.org", "Notes/tides.md"];

    expect(await flags(null, web, handed)).toEqual([
      [sites, false],
      [sites, true],
    ]);
    expect(await flags(QUOTE, web, addedStep("branch-2"))).toEqual([
      [sites, true],
      [["Notes/tides.md", "tides.example.org"], false],
    ]);
  });

  it("keeps the named sites within what a stored proposal can hold", async () => {
    const paths = ["p".repeat(4001), ...Array.from({ length: 8 }, (_, index) => `${index}.md`)];
    const many = () => [
      retrieved("file", webSource("file:///tides"), "No host"),
      ...paths.map((path) => retrieved(path, markdownSource(path), "Note")),
    ];
    const model = new ReviewModel([reply(addedStep("branch-2"))]);
    const proposal = await review(model, undefined, many).propose(state(QUOTE));
    const { sites } = proposal.add[0]!.evidence;

    expect(sites.map((site) => site.length)).toEqual([4000, 4, 4, 4, 4, 4, 4, 4]);
  });

  it("proposes nothing without a model round or after a failed reply", async () => {
    const silent = new ReviewModel([reply(addedStep("branch-2"))]);
    const empty = { add: [], cancel: [] };

    expect(await review(silent, () => false).propose(state(QUOTE))).toEqual(empty);
    expect(silent.reviews).toHaveLength(0);
    const broken = new ReviewModel([], () => {
      throw new Error("Server busy.");
    });
    expect(await review(broken).propose(state(QUOTE))).toEqual(empty);
  });
});
