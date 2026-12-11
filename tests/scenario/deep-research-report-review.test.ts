import type { ResearchRequest, ResearchStreamEvent } from "@application/contracts/research";
import type { ResearchServiceOptions } from "@application/use-cases/research";
import {
  ENGLISH_RESEARCH_LABELS,
  MAX_REPORT_DRAFT_CHARS,
  applyReportFixes,
  initialExecutions,
  nextResearchSection,
  planReportFixes,
  validateResearchSection,
  type ResearchBranch,
  type ResearchReportReview,
  type ResearchState,
  type ResearchTurnInput,
} from "@core/research/deepResearch";
import { CONCISE_REPORT_INSTRUCTION } from "@application/use-cases/research/deep-research/ReportSynthesisService";
import { collectAsync } from "../support/async";
import {
  BranchModelRounds,
  PlanAndReportModel,
  REVIEW_QUOTE,
  ResearchRegistry,
  ReviewModel,
  collectedResearch,
  deepResearchService,
  remarksReply,
  reportRemark,
  researchBranch,
  reviewReply,
  reviewStep,
  reviewableResearch,
  storedResearch,
  type MemoryResearchState,
} from "../support/deepResearch";
import { markdownSource, retrieved } from "../support/factories";
import { FakeRetriever } from "../support/researchFakes";

const CHART = JSON.stringify({
  title: "Readings",
  chartType: "line",
  series: [
    {
      name: "Readings",
      points: [
        { x: 2023, y: 12.5 },
        { x: 2024, y: 15 },
      ],
    },
  ],
});
const ANSWER = `## Answer\n\nThe moon causes tides.\n\n\`\`\`attest-chart\n${CHART}\n\`\`\`\n\n`;
const DRAFT = `${ANSWER}## Dates\n\nIt was seen in 2023 or 2024.\n`;

const rewrite = (text: string) => `<section number="2">\n## Dates\n\n${text}\n</section>`;

const PRICES = "## Prices\n\n| Material | Price |\n| --- | --- |\n| Block | 6 300 |\n\n";
const PRICED = `${PRICES}## Conclusion\n\nA block costs 6 300 rub.\n`;
const REPRICED = PRICES.replace("6 300", "5 350");
const section = (number: number, body: string) =>
  `<section number="${number}">\n${body}\n</section>`;

function model(): PlanAndReportModel {
  const scripted = new PlanAndReportModel();
  scripted.reportBody = DRAFT;
  return scripted;
}

async function turn(
  chat: ConstructorParameters<typeof ReviewModel>[2] & object,
  port: MemoryResearchState,
  type: "continue" | "report" | "cancel" | ResearchTurnInput = "continue",
  request: Partial<ResearchRequest> = {},
  service: Partial<ResearchServiceOptions> = {},
) {
  const research: ResearchTurnInput =
    typeof type === "string" ? { type, researchId: "research-1" } : type;
  const events = await collectAsync(
    deepResearchService(chat, service).answer({
      question: research.type,
      mode: "deep-research",
      researchState: port,
      research,
      ...request,
    }),
  );
  const last = events.at(-1);
  return { events, answer: last?.type === "complete" ? last.answer : null };
}

const final = (port: MemoryResearchState): ResearchState => port.commits.at(-1)!;

/** Builds the turn that answers the pending report review of the port with the given choice. */
function choice(port: MemoryResearchState, payload: unknown): ResearchTurnInput {
  const { researchId, revision, pending } = final(port);
  return {
    type: "decision",
    decision: {
      researchId,
      decisionId: pending!.decisionId,
      expectedRevision: revision,
      payload,
    },
  };
}

const proposed = (port: MemoryResearchState) => final(port).reportReview!.rounds[0]!.proposal!;

const reviews = (port: MemoryResearchState): ResearchReportReview[] =>
  port.commits.flatMap((state) => (state.phase === "reviewing" ? [state.reportReview!] : []));

const user = (request: { messages: readonly { content: unknown }[] }): string =>
  String(request.messages.at(-1)!.content);

const steps = (events: readonly ResearchStreamEvent[]) =>
  events.flatMap((event) =>
    event.type === "research-activity" && event.activity.stage === "review"
      ? [event.activity.step]
      : [],
  );

function reviewing(review: Partial<ResearchReportReview> = {}, finding?: string): ResearchState {
  return {
    ...collectedResearch("balanced", finding),
    phase: "reviewing",
    reportReview: { draft: DRAFT, concise: false, cut: false, rounds: [], done: false, ...review },
  };
}

const ANCHOR_CLAIM = "The anchor saw one tide.";
const CHECK = "Find the date of the sighting.";

function anchored(anchor: Partial<ResearchBranch> = {}): ResearchState {
  const state = collectedResearch();
  const claims = [{ text: ANCHOR_CLAIM, citationTokens: ["source-9:revision-1"], quote: null }];
  return {
    ...state,
    plan: {
      ...state.plan!,
      branches: [researchBranch(1, anchor)],
      approvedAt: "2026-05-15T23:00:00.000Z",
    },
    executions: state.executions.map((execution) => ({
      ...execution,
      finding: { ...execution.finding!, claims },
    })),
    budget: { ...state.budget!, consumed: { ...state.budget!.consumed, searches: 0 } },
  };
}

const researchReply = (...tasks: string[]) =>
  JSON.stringify({
    remarks: tasks.map((task) => ({
      section: 2,
      problem: "Two dates.",
      needs: "research",
      title: "Check the date",
      task,
    })),
  });

const PLACE = "Find the place of the sighting.";

interface Scripted {
  draft: string;
  review: string;
}

const twoSections: Scripted = {
  draft: "## Answer\n\nTides [source-1:revision-1].\n\n## Dates\n\nSeen [source-2:revision-1].\n",
  review: JSON.stringify({
    remarks: [1, 2].map((section) => ({
      section,
      problem: "No source.",
      needs: "research",
      title: "Check",
      task: CHECK,
    })),
  }),
};

/**
 * A research of two completed branches, each cited by its own section of `twoSections`, whose
 * budget can start two fixes. The first searches the index, the second what the scope says.
 */
function twoAnchors(scope: ResearchBranch["sourceScope"] = "indexOnly"): ResearchState {
  const state = anchored();
  const [first] = state.executions;
  const cited = (index: number) => ({
    ...first!,
    workId: `branch-${index}-gather-1`,
    branchId: `branch-${index}`,
    finding: { text: "Found.", citationTokens: [`source-${index}:revision-1`], partial: false },
  });
  return {
    ...state,
    plan: {
      ...state.plan!,
      branches: [researchBranch(1), researchBranch(2, { sourceScope: scope })],
    },
    executions: [cited(1), cited(2)],
    budget: {
      ...state.budget!,
      consumed: { ...state.budget!.consumed, branchAttempts: 2 },
      attemptsByBranch: { "branch-1": 1, "branch-2": 1 },
    },
  };
}

/** The agents of a chat that can search one note and cite what they found. */
function agents(mode: "auto" | "propose" | "strict" = "auto") {
  const rounds = new BranchModelRounds();
  rounds.closing = (_task, id) => `\n\nKEY CLAIMS\n- The moon matters [${id}] || "${REVIEW_QUOTE}"`;
  const registry = new ResearchRegistry();
  const note = retrieved("chunk-tides-1", markdownSource("Notes/tides.md"), REVIEW_QUOTE);
  return {
    rounds,
    request: {
      researchPlanModeOf: () => mode,
      finalizeAnswer: registry.finalizeAnswer,
      resolveEvidence: registry.resolveEvidence,
    },
    service: {
      modelRound: rounds,
      retriever: new FakeRetriever({ chunks: [note], citations: [], usedFallback: false }),
    },
  };
}

/** Fails unless every stored state of the run reads back with the same plan and review. */
function expectReadable(states: readonly ResearchState[]): void {
  for (const state of states) {
    const [read] = storedResearch(state).commits;
    expect(read!.plan).toEqual(state.plan);
    expect(read!.reportReview).toEqual(state.reportReview);
  }
}

describe("deep research report review", () => {
  it("runs a branch for a research remark in auto mode and publishes what its agent found", async () => {
    const chat = model();
    chat.reviewReplies = [researchReply(CHECK, PLACE)];
    chat.revisionReplies = [rewrite("It was seen in 2024 [source-1:revision-1].")];
    const port = storedResearch(anchored());
    const { rounds, request, service } = agents();

    const { answer } = await turn(chat, port, "continue", request, service);

    expect(rounds.tasks).toHaveLength(1);
    expect(rounds.tasks[0]).toContain(CHECK);
    expect(rounds.tasks[0]).toContain(ANCHOR_CLAIM);
    expect(chat.requests).toHaveLength(1);
    expect(user(chat.revisions[0]!)).toContain("The moon pulls the oceans");
    expect(answer!.answer).toContain("It was seen in 2024 [source-1:revision-1].");
    expect(answer!.citations).toMatchObject([{ id: "source-1:revision-1" }]);
    const { plan, report } = final(port);
    expect(plan!.branches).toMatchObject([{}, { origin: "review", reviewRound: 1 }]);
    expect(report!.completedBranches).toEqual(plan!.branches.map((branch) => branch.branchId));
    expect(final(port).reportReview!.rounds[0]).toMatchObject({
      revised: true,
      branches: [plan!.branches[1]!.branchId],
    });
    expect(port.commits.filter((state) => state.phase === "completed")).toHaveLength(1);
    expectReadable(port.commits.slice(0, -1));
  });

  it("publishes the draft when the revision is cut and records that call in the diagnostics of the turn", async () => {
    const chat = model();
    chat.reviewReplies = [researchReply(CHECK)];
    chat.revisionReplies = [{ cut: rewrite("Seen in 20") }];
    const port = storedResearch(anchored());
    const { request, service } = agents("strict");

    const { answer } = await turn(
      chat,
      port,
      "continue",
      { ...request, includeContextDiagnostics: true },
      service,
    );

    expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    expect(final(port).phase).toBe("completed");
    const { review, phaseAfter } = answer!.contextDiagnostics!.deepResearch!;
    expect(phaseAfter).toBe("completed");
    expect(review).toMatchObject({
      done: true,
      rounds: [{ round: 1, revised: true, remarks: [{ section: 2, needs: "research" }] }],
    });
    expect(review!.calls.map(({ kind, outcome }) => [kind, outcome])).toEqual([
      ["review", "ok"],
      ["revision", "cut"],
    ]);

    const stored = reviewing();
    const spent = {
      ...stored,
      budget: {
        ...stored.budget!,
        consumed: { ...stored.budget!.consumed, modelRounds: 160 },
      },
    };
    const skipped = await turn(
      model(),
      storedResearch(spent),
      "continue",
      { ...request, includeContextDiagnostics: true },
      service,
    );
    expect(skipped.answer!.contextDiagnostics!.deepResearch!.review!.calls).toEqual([
      { kind: "review", round: 1, outcome: "no-round", inputChars: 0, outputChars: 0 },
    ]);
  });

  it("restarts the turn for every plan review and report review round the preset allows", async () => {
    const chat = model();
    chat.reviewReplies = [researchReply(CHECK), researchReply("Find the place.")];
    chat.revisionReplies = [rewrite("Seen in 2024."), rewrite("Seen in 2024 at sea.")];
    const planReviews = new ReviewModel(
      [reviewReply(reviewStep("branch-1")), reviewReply(reviewStep("branch-2"))],
      undefined,
      chat,
    );
    const port = storedResearch(
      reviewableResearch([
        researchBranch(1),
        researchBranch(2, { dependsOn: ["branch-1"] }),
        researchBranch(3, { dependsOn: ["branch-2"] }),
      ]),
    );
    const { request, service } = agents();

    const { answer } = await turn(planReviews, port, "continue", request, {
      ...service,
      now: () => new Date("2026-01-01T01:00:00.000Z"),
    });

    expect(final(port).plan!.branches.map((branch) => branch.reviewRound)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1,
      2,
    ]);
    expect(answer!.answer).toContain("Seen in 2024 at sea.");
    expectReadable(port.commits.slice(0, -1));
  });

  it("rewrites a research remark in strict mode, without a chat or when the budget cannot start a fix", async () => {
    const closed = anchored();
    const spent: ResearchState = {
      ...closed,
      budget: { ...closed.budget!, closed: { reason: "exhausted", dimension: null } },
    };
    const noChat = agents().request;
    const rows: [string, ResearchState, Partial<ResearchRequest>][] = [
      ["strict", anchored(), agents("strict").request],
      ["without a chat", anchored(), { ...noChat, researchPlanModeOf: undefined }],
      ["closed budget in auto mode", spent, agents("auto").request],
      ["closed budget in propose mode", spent, agents("propose").request],
    ];
    for (const [name, state, asked] of rows) {
      const chat = model();
      chat.reviewReplies = [researchReply(CHECK)];
      chat.revisionReplies = [rewrite("Seen in 2024.")];
      const port = storedResearch(state);
      const { rounds, service } = agents();

      const { answer } = await turn(chat, port, "continue", asked, service);

      expect([name, rounds.tasks.length, final(port).plan!.branches.length]).toEqual([name, 0, 1]);
      expect(answer!.answer).toContain("Seen in 2024.");
    }
  });

  it("pauses in propose mode with the fixes and waits for the choice whatever else is asked", async () => {
    const chat = model();
    chat.reviewReplies = [researchReply(CHECK, PLACE)];
    const port = storedResearch(twoAnchors());
    const { rounds, request, service } = agents("propose");

    const { answer } = await turn(chat, port, "continue", request, service);

    expect(answer!.answer).toBe("The review proposes 2 fixes. Choose which to run.");
    const reloaded = storedResearch(final(port));
    const paused = final(reloaded);
    expect(paused).toEqual(final(port));
    expect(paused.pending).toMatchObject({
      kind: "report-review",
      artifactRevision: paused.plan!.revision,
    });
    expect(proposed(reloaded).map((fix) => fix.branch.task.split("\n")[0])).toEqual([CHECK, PLACE]);
    const refusals: [Parameters<typeof turn>[2], string][] = [
      ["continue", "research-continue-unavailable"],
      ["report", "research-report-unavailable"],
      [choice(reloaded, { items: "all" }), "research-invalid-decision"],
      [choice(reloaded, { items: ["branch-1"] }), "research-invalid-decision"],
    ];
    for (const [asked, reason] of refusals) {
      await expect(
        turn(chat, reloaded, asked, agents("auto").request, service),
      ).rejects.toMatchObject({ details: { reason } });
    }
    await expect(
      collectAsync(
        deepResearchService(chat, service).answer({
          question: "Also check the place.",
          mode: "deep-research",
          researchState: reloaded,
          ...request,
        }),
      ),
    ).rejects.toMatchObject({ details: { reason: "research-active" } });
    expect(reloaded.commits).toEqual([paused]);
    expect([chat.reviews.length, chat.revisions.length, rounds.tasks.length]).toEqual([1, 0, 0]);

    await turn(chat, reloaded, "cancel", request, service);
    const section = nextResearchSection(null, final(reloaded));
    expect(validateResearchSection(JSON.parse(JSON.stringify(section)))).toMatchObject({
      ok: true,
      value: { active: null, history: [{ phase: "cancelled" }] },
    });
  });

  it("runs only the chosen fix after a reload, however old the plan, and revises with every remark", async () => {
    const chat = model();
    chat.reviewReplies = [
      JSON.stringify({
        remarks: [
          ...JSON.parse(researchReply(CHECK, PLACE)).remarks,
          { section: 1, problem: "Unclear.", needs: "rewrite" },
        ],
      }),
    ];
    chat.revisionReplies = [rewrite("Seen at sea [source-1:revision-1].")];
    const port = storedResearch(twoAnchors());
    const { rounds, request, service } = agents("propose");
    await turn(chat, port, "continue", request, service);
    const reloaded = storedResearch(final(port));
    const chosen = proposed(reloaded)[1]!.branch.branchId;
    const asked = final(reloaded).revision;

    const { answer } = await turn(chat, reloaded, choice(reloaded, { items: [chosen] }), request, {
      ...service,
      now: () => new Date("2027-05-16T00:00:00.000Z"),
    });

    expect(reloaded.expectedRevisions[0]).toBe(asked);
    expect(rounds.tasks).toHaveLength(1);
    expect(rounds.tasks[0]).toContain(PLACE);
    expect(rounds.tasks[0]).not.toContain(CHECK);
    expect(final(reloaded).plan!.branches.map((branch) => branch.branchId)).toEqual([
      "branch-1",
      "branch-2",
      chosen,
    ]);
    expect(user(chat.revisions[0]!)).toContain("Two dates.");
    expect(user(chat.revisions[0]!)).toContain("Unclear.");
    expect(chat.reviews).toHaveLength(2);
    expect(answer!.answer).toContain("Seen at sea");
    expectReadable(reloaded.commits.slice(0, -1));
  });

  it("revises once and reviews no further when the fixes are skipped, also after a stop", async () => {
    const chat = model();
    chat.reviewReplies = [researchReply(CHECK)];
    const stop = new AbortController();
    chat.revisionReplies = [
      () => {
        stop.abort();
        return rewrite("Written after the stop.");
      },
      rewrite("Seen in 2024."),
    ];
    const port = storedResearch(anchored());
    const { rounds, request, service } = agents("propose");
    await turn(chat, port, "continue", request, service);

    await expect(
      turn(chat, port, choice(port, { items: [] }), { ...request, signal: stop.signal }, service),
    ).rejects.toMatchObject({ name: "AbortError" });
    const reloaded = storedResearch(final(port));
    expect(final(reloaded).reportReview!.rounds).toMatchObject([
      { revised: false, declined: true },
    ]);
    const { answer } = await turn(chat, reloaded, "continue", request, service);

    expect([chat.reviews.length, chat.revisions.length, rounds.tasks.length]).toEqual([1, 2, 0]);
    expect(final(reloaded).plan!.branches).toHaveLength(1);
    expect(answer!.answer).toContain("Seen in 2024.");
    expectReadable(reloaded.commits.slice(0, -1));
  });

  it("pauses in auto mode, offering every fix, when one of them could send notes to the web", async () => {
    const rows: [ResearchState, Scripted, boolean[]][] = [
      [
        anchored({ sourceScope: "indexAndWeb" }),
        { draft: DRAFT, review: researchReply(CHECK) },
        [true],
      ],
      [twoAnchors("webOnly"), twoSections, [false, true]],
    ];
    for (const [state, scripted, needsApproval] of rows) {
      const chat = model();
      chat.reportBody = scripted.draft;
      chat.reviewReplies = [scripted.review];
      const port = storedResearch(state);
      const { rounds, request, service } = agents("auto");

      await turn(chat, port, "continue", request, service);

      const paused = final(storedResearch(final(port)));
      expect(paused.pending?.kind).toBe("report-review");
      expect(proposed(port).map((fix) => fix.needsApproval)).toEqual(needsApproval);
      expect([rounds.tasks.length, chat.revisions.length]).toEqual([0, 0]);
      expect(paused.plan!.branches).toHaveLength(state.plan!.branches.length);
    }
  });

  it("skips an added branch the budget cannot start before it revises the draft", async () => {
    const remark = {
      ...reportRemark(1, 2, "Two dates."),
      needs: "research" as const,
      title: "Check",
      task: CHECK,
    };
    const state: ResearchState = {
      ...anchored(),
      phase: "reviewing",
      reportReview: {
        draft: DRAFT,
        concise: false,
        cut: false,
        rounds: [{ remarks: [remark], revised: false }],
        done: false,
      },
    };
    const fixes = planReportFixes(
      state.plan!,
      state.executions,
      [remark],
      ["", ""],
      () => "branch-9",
    );
    const grown = applyReportFixes(state, fixes, state.updatedAt);
    const waiting = { ...grown.executions[1]!, workId: "branch-2-gather-1", branchId: "branch-2" };
    const port = storedResearch({
      ...grown,
      plan: { ...grown.plan!, branches: [...grown.plan!.branches, researchBranch(2)] },
      executions: [...grown.executions, waiting],
      budget: { ...grown.budget!, closed: { reason: "exhausted", dimension: "searches" } },
    });
    const chat = model();
    let atRevision: unknown;
    chat.revisionReplies = [
      () => {
        atRevision = final(port).executions.slice(1);
        return rewrite("Seen in 2024.");
      },
    ];
    const { rounds, request, service } = agents();

    await turn(chat, port, "continue", request, service);

    expect(rounds.tasks).toHaveLength(0);
    expect(atRevision).toMatchObject([
      { state: "skipped", terminalReason: ENGLISH_RESEARCH_LABELS.reviewFixNotRun },
      { state: "pending" },
    ]);
    expect(final(port).phase).toBe("completed");
    expectReadable(port.commits.slice(0, -1));
  });

  it("runs an added branch on the next turn when the turn is stopped before or during it", async () => {
    const chat = model();
    chat.reviewReplies = [researchReply(CHECK)];
    chat.revisionReplies = [rewrite("Seen in 2024.")];
    const port = storedResearch(anchored());
    const { rounds, request, service } = agents();
    const run = (signal?: AbortSignal, target = port, type: "continue" | "report" = "continue") =>
      turn(chat, target, type, { ...request, ...(signal ? { signal } : {}) }, service);
    let stopOnCommit: AbortController | null = null;
    const commit = port.commit.bind(port);
    port.commit = async (next, revision) => {
      await commit(next, revision);
      if (next.plan!.branches.length > 1) stopOnCommit?.abort();
    };

    for (const moment of ["while the branch is added", "before its agent starts"]) {
      stopOnCommit = new AbortController();
      await expect(run(stopOnCommit.signal)).rejects.toMatchObject({ name: "AbortError" });
      expect([moment, rounds.tasks.length, final(port).executions[1]!.state]).toEqual([
        moment,
        0,
        "pending",
      ]);
    }
    stopOnCommit = null;

    const during = new AbortController();
    rounds.hang.add(CHECK);
    rounds.onHang = () => during.abort();
    await expect(run(during.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(final(port).executions[1]).toMatchObject({ state: "running" });
    expect(final(port).reportReview!.rounds).toMatchObject([{ revised: false }]);

    rounds.hang.clear();
    const askedNow = storedResearch(final(port));
    await run(undefined, askedNow, "report");
    expect([rounds.tasks.length, chat.revisions.length]).toEqual([1, 0]);
    expect(final(askedNow).executions[1]).toMatchObject({
      state: "skipped",
      terminalReason: ENGLISH_RESEARCH_LABELS.reviewFixNotRun,
    });
    expectReadable(askedNow.commits.slice(0, -1));

    const stopped = final(port);
    const other = { ...stopped.plan!, branches: [researchBranch(2)] };
    const resumed = storedResearch({
      ...stopped,
      plan: { ...stopped.plan!, branches: [...stopped.plan!.branches, ...other.branches] },
      executions: [...stopped.executions, ...initialExecutions(other)],
    });
    const { answer } = await run(undefined, resumed);
    expect(rounds.tasks).toHaveLength(2);
    expect(final(resumed).executions.slice(1)).toMatchObject([
      { state: "completed", attempts: 2 },
      { state: "pending", attempts: 0 },
    ]);
    expect(answer!.answer).toContain("Seen in 2024.");
  });

  it("publishes the section rewritten for a remark and keeps the others word for word", async () => {
    const chat = model();
    chat.reviewReplies = [remarksReply([2, "Two dates."])];
    chat.revisionReplies = [
      rewrite("It was seen in 2024.[source-9:revision-1][url:https://invented.example/page]"),
    ];
    const port = storedResearch(collectedResearch());

    const { events, answer } = await turn(chat, port, "continue", {
      includeContextDiagnostics: true,
    });

    expect(final(port).phase).toBe("completed");
    expect(answer!.answer).toContain("## Answer\n\nThe moon causes tides.");
    expect(answer!.answer).toContain("## Dates\n\nIt was seen in 2024.");
    expect(answer!.answer).not.toMatch(/source-9|invented\.example/);
    expect(answer!.answer).not.toContain("2023 or 2024");
    expect(chat.reconciles).toHaveLength(0);
    expect(answer!.artifacts).toMatchObject([{ type: "chart", title: "Readings" }]);
    expect(
      reviews(port).map((review) => [review.rounds.map((round) => round.revised), review.done]),
    ).toEqual([
      [[], false],
      [[false], false],
      [[true], false],
      [[true], true],
    ]);
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
    expect(steps(events)).toEqual([
      { kind: "reviewing", round: 1, rounds: 2 },
      { kind: "revising", round: 1, rounds: 2, remarks: 1 },
      { kind: "reviewing", round: 2, rounds: 2 },
    ]);
    expect(answer!.contextDiagnostics?.deepResearch?.tokensByStage).toContainEqual(
      expect.objectContaining({ stage: "review", requests: 3 }),
    );
  });

  it("publishes a conclusion rewritten to agree with the revised table, in one extra call and one commit of the draft", async () => {
    const chat = model();
    chat.reportBody = PRICED;
    chat.reviewReplies = [remarksReply([1, "Wrong price."])];
    chat.revisionReplies = [section(1, REPRICED.trim())];
    chat.reconcileReplies = [section(2, "## Conclusion\n\nA block costs 5 350 rub.")];
    const port = storedResearch(collectedResearch());

    const { answer } = await turn(chat, port);

    expect(answer!.answer).toContain("| Block | 5 350 |");
    expect(answer!.answer).toContain("A block costs 5 350 rub.");
    expect(answer!.answer).not.toContain("6 300");
    expect([chat.reviews.length, chat.revisions.length, chat.reconciles.length]).toEqual([2, 1, 1]);
    const [request] = chat.reconciles;
    expect(user(request!)).toContain("| Block | 5 350 |");
    expect(user(request!)).toContain('<remark section="2">');
    expect(user(request!)).toContain("<quote>A block costs 6 300 rub.</quote>");
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
    const drafts = reviews(port).map((review) => review.draft);
    expect(drafts.filter((draft) => draft !== PRICED)).toHaveLength(2);
    expect(drafts.indexOf(drafts.find((draft) => draft !== PRICED)!)).toBe(
      reviews(port).findIndex((review) => review.rounds[0]?.revised),
    );
    expect(drafts.at(-1)).toBe(`${REPRICED}## Conclusion\n\nA block costs 5 350 rub.\n`);
  });

  it("publishes the first revision when the pass fails, comes back cut or cannot be read", async () => {
    const replies = [
      () => {
        throw new Error("Model down");
      },
      { cut: section(2, "## Conclusion\n\nA block costs 5 350 rub.") },
      "Both sections agree.",
    ];
    for (const reply of replies) {
      const chat = model();
      chat.reportBody = PRICED;
      chat.reviewReplies = [remarksReply([1, "Wrong price."])];
      chat.revisionReplies = [section(1, REPRICED.trim())];
      chat.reconcileReplies = [reply];
      const port = storedResearch(collectedResearch());

      const { answer } = await turn(chat, port);

      expect(chat.reconciles).toHaveLength(1);
      expect(answer!.answer).toContain("| Block | 5 350 |");
      expect(answer!.answer).toContain("A block costs 6 300 rub.");
      for (const state of port.commits.slice(0, -1)) storedResearch(state);
      expect(reviews(port).at(-1)).toMatchObject({ rounds: [{ revised: true }], done: true });
    }
  });

  it("makes the report agree after the revision that follows a fix branch in auto mode", async () => {
    const chat = model();
    chat.reportBody =
      "## Answer\n\nThe tide was 6 300 mm.\n\n## Dates\n\nA tide of 6 300 mm was seen.\n";
    chat.reviewReplies = [researchReply(CHECK)];
    chat.revisionReplies = [rewrite("A tide of 5 350 mm was seen [source-1:revision-1].")];
    chat.reconcileReplies = [section(1, "## Answer\n\nThe tide was 5 350 mm.")];
    const port = storedResearch(anchored());
    const { rounds, request, service } = agents();

    const { answer } = await turn(chat, port, "continue", request, service);

    expect(rounds.tasks).toHaveLength(1);
    expect(chat.reconciles).toHaveLength(1);
    expect(answer!.answer).toContain("The tide was 5 350 mm.");
    expect(answer!.answer).not.toContain("6 300");
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
  });

  it("ends the review with the draft when the reviewer has no remark, cannot be read or fails", async () => {
    const replies = [
      remarksReply(),
      "Nothing to add.",
      () => {
        throw new Error("Model down");
      },
    ];
    for (const reply of replies) {
      const chat = model();
      chat.reviewReplies = [reply];
      const port = storedResearch(collectedResearch());

      const { answer } = await turn(chat, port);

      expect([chat.reviews.length, chat.revisions.length]).toEqual([1, 0]);
      expect(reviews(port).at(-1)).toMatchObject({ rounds: [], done: true });
      expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    }
  });

  it("stops after the two rounds of a balanced research although the reviewer still has remarks", async () => {
    const chat = model();
    chat.reviewReplies = [
      remarksReply([2, "Two dates."]),
      remarksReply([2, "No place."]),
      remarksReply([2, "Never asked."]),
    ];
    chat.revisionReplies = [rewrite("Seen in 2024."), rewrite("Seen in 2024 at sea.")];
    const port = storedResearch(collectedResearch());

    const { answer } = await turn(chat, port);

    expect([chat.reviews.length, chat.revisions.length]).toEqual([2, 2]);
    expect(user(chat.reviews[0]!)).not.toContain("<raised>");
    expect(user(chat.reviews[1]!)).toContain("<raised>Two dates.</raised>");
    expect(user(chat.reviews[1]!)).toContain("Seen in 2024.");
    for (const state of port.commits.slice(0, -1)) storedResearch(state);
    expect(final(port).phase).toBe("completed");
    expect(answer!.answer).toContain("Seen in 2024 at sea.");
  });

  it("publishes the draft and reviews no further when a revision fails or comes back unusable", async () => {
    const replies = [
      () => {
        throw new Error("Model down");
      },
      { cut: rewrite("Seen in 2024.") },
      "I would rather not.",
    ];
    for (const reply of replies) {
      const chat = model();
      chat.reviewReplies = [remarksReply([2, "Two dates."])];
      chat.revisionReplies = [reply];
      const port = storedResearch(collectedResearch());

      const { answer } = await turn(chat, port);

      expect([chat.reviews.length, chat.revisions.length]).toEqual([1, 1]);
      expect(reviews(port).at(-1)).toMatchObject({
        draft: DRAFT,
        rounds: [{ revised: true }],
        done: true,
      });
      expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    }
  });

  it("continues a stored review with the revision of its last round, not with a new draft", async () => {
    const chat = model();
    chat.revisionReplies = [rewrite("Seen in 2024.")];
    const rounds = [
      { remarks: [reportRemark(1, 1, "Unclear.")], revised: true },
      { remarks: [reportRemark(2, 2, "Two dates.")], revised: false },
    ];
    const longerThanConciseShare = "Tides. ".repeat(3_000);
    const port = storedResearch(reviewing({ concise: true, rounds }, longerThanConciseShare));

    const { answer } = await turn(chat, port);

    expect([chat.requests.length, chat.reviews.length, chat.revisions.length]).toEqual([0, 0, 1]);
    expect(String(chat.revisions[0]!.messages[0]!.content)).toContain(CONCISE_REPORT_INSTRUCTION);
    expect(port.commits.map((state) => state.phase)).toEqual([
      "reviewing",
      "reviewing",
      "reviewing",
      "completed",
    ]);
    expect(answer!.answer).toContain("Seen in 2024.");
    expect(answer!.answer).toContain("Some collected material was shortened before the summary.");
  });

  it("publishes without a review when the report is asked for now, from the stored draft with no model call", async () => {
    const chat = model();
    const port = storedResearch(
      reviewing({ rounds: [{ remarks: [reportRemark(1, 2, "Two dates.")], revised: false }] }),
    );

    const { answer } = await turn(chat, port, "report");

    expect([chat.requests.length, chat.reviews.length, chat.revisions.length]).toEqual([0, 0, 0]);
    expect(reviews(port)).toMatchObject([{}, { done: true }]);
    expect(final(port).report!.stopReason).toBe(ENGLISH_RESEARCH_LABELS.stopUser);
    expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    expect(answer!.answer).toContain(`Stop reason: ${ENGLISH_RESEARCH_LABELS.stopUser}`);

    const gathering = storedResearch({ ...collectedResearch(), phase: "gathering" });
    await turn(chat, gathering, "report");

    expect([chat.requests.length, chat.reviews.length]).toEqual([1, 0]);
    expect(final(gathering).phase).toBe("completed");
  });

  it("reviews only a whole draft that can be stored, of a preset with review rounds", async () => {
    const filled = (length: number) => `${DRAFT}${"a".repeat(length - DRAFT.length)}`;
    const rows: [string, number, (chat: PlanAndReportModel) => ResearchState][] = [
      ["conservative", 0, () => collectedResearch("conservative")],
      [
        "cut",
        0,
        (chat) => {
          chat.cutReport = true;
          return collectedResearch();
        },
      ],
      [
        "too long",
        0,
        (chat) => {
          chat.reportBody = filled(MAX_REPORT_DRAFT_CHARS + 1);
          return collectedResearch();
        },
      ],
      [
        "at the bound",
        1,
        (chat) => {
          chat.reportBody = filled(MAX_REPORT_DRAFT_CHARS);
          return collectedResearch();
        },
      ],
    ];
    for (const [name, reviewed, arrange] of rows) {
      const chat = model();
      const port = storedResearch(arrange(chat));

      const { answer } = await turn(chat, port);

      expect([name, chat.reviews.length, reviews(port).length > 0]).toEqual([
        name,
        reviewed,
        reviewed > 0,
      ]);
      expect(answer!.answer).toContain("It was seen in 2023 or 2024.");
    }
  });

  it("keeps the last commit when stopped during the review or the revision and goes on from it", async () => {
    const chat = model();
    const port = storedResearch(collectedResearch());
    let stop = new AbortController();
    chat.reviewReplies = [
      () => {
        stop.abort();
        throw new DOMException("Stopped", "AbortError");
      },
      remarksReply([2, "Two dates."]),
    ];
    chat.revisionReplies = [
      () => {
        stop.abort();
        return rewrite("Written after the stop.");
      },
      rewrite("Seen in 2024."),
    ];

    await expect(turn(chat, port, "continue", { signal: stop.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(final(port)).toMatchObject({
      phase: "reviewing",
      reportReview: { rounds: [], done: false },
    });

    stop = new AbortController();
    await expect(turn(chat, port, "continue", { signal: stop.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(final(port).reportReview).toMatchObject({
      draft: DRAFT,
      rounds: [{ revised: false }],
      done: false,
    });

    const { answer } = await turn(chat, port);
    expect(chat.requests).toHaveLength(1);
    expect(answer!.answer).toContain("Seen in 2024.");
  });
});
