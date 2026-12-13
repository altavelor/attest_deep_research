import type { ChatPageCaches } from "@application/ports";
import {
  bindAnswerToConversationRegistry,
  createConversationSourceRegistry,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { createResearchLabelCatalogue } from "@adapters/i18n";
import { ENGLISH_RESEARCH_LABELS, label, literalMarkdown } from "@core/research/deepResearch";
import { MainBranchRunner } from "@application/use-cases/research/deep-research";
import {
  boundFindingText,
  initialExecutions,
  initialPlanReview,
} from "@core/research/deepResearch";
import type { ReportSynthesisService } from "@application/use-cases/research/deep-research/ReportSynthesisService";
import { runResearch } from "@application/use-cases/research/deep-research/researchRun";
import { markdownSource, retrieved, webSource } from "../support/factories";
import { collectAsync } from "../support/async";
import {
  collectedResearch,
  MemoryResearchState,
  deepResearchService,
  researchBranch,
  researchPlan,
  pausedResearch,
  pendingResearch,
  planReply,
} from "../support/deepResearch";
import type { ContextDiagnostics } from "@core/diagnostics";
import type { ResearchState } from "@core/research/deepResearch";
import { FakeChatModel } from "../support/researchFakes";

describe("deep research strategy", () => {
  it("rethrows a failed plan in the research language, inert and bounded, on every path that plans", async () => {
    const ru = createResearchLabelCatalogue().labelsFor("ru");
    const russian = (state: ResearchState): ResearchState => ({ ...state, language: "ru" });
    const attempt = async (stored: ResearchState | null, payload: unknown, failure: Error) => {
      const port = new MemoryResearchState();
      if (stored) port.commits.push(russian(stored));
      let calls = 0;
      const answer = deepResearchService({
        listModels: async () => [],
        async *streamChat() {
          if (stored || ++calls > 1) throw failure;
          yield { content: JSON.stringify({ status: "ready", assumptions: [] }), isComplete: true };
        },
      }).answer({
        question: "Почему бывают приливы?",
        mode: "deep-research",
        researchState: port,
        ...(stored
          ? {
              research: {
                type: "decision" as const,
                decision: {
                  researchId: stored.researchId,
                  decisionId: stored.pending!.decisionId,
                  expectedRevision: stored.revision,
                  payload,
                },
              },
            }
          : {}),
      });
      const error = await collectAsync(answer).then(
        () => null,
        (thrown: Error) => thrown,
      );
      return { error: error!, state: port.commits.at(-1)! };
    };
    const planFailed = (reason: string) => label(ru, "planFailedReason", { reason });

    const started = await attempt(null, null, new Error("Provider returned HTTP 401."));
    expect(started.error.message).toBe(planFailed("Provider returned HTTP 401."));
    expect(started.state).toMatchObject({ phase: "failed", terminalReason: ru.planFailed });
    const regenerated = await attempt(
      pendingResearch(),
      { action: "regenerate", instruction: null },
      new Error("![x](http://a.example)"),
    );
    expect(regenerated.error.message).toBe(planFailed(literalMarkdown("![x](http://a.example)")));
    const replanned = await attempt(
      pausedResearch(true),
      { action: "replan" },
      new Error("x".repeat(5000)),
    );
    expect(replanned.error.message).toHaveLength(500);
    expect(replanned.error.message.startsWith(planFailed("xxx"))).toBe(true);
    const aborted = await attempt(
      pausedResearch(true),
      { action: "replan" },
      new DOMException("Stopped", "AbortError"),
    );
    expect(aborted.error).toMatchObject({ name: "AbortError", message: "Stopped" });
  });

  it("keeps the initial plan request in the turn diagnostics, also when the plan call fails, and none when the turn ends at clarification questions", async () => {
    const turn = async (clarification: object) => {
      const model = new FakeChatModel([
        [{ content: JSON.stringify(clarification), isComplete: true }],
        [{ content: planReply(), isComplete: true }],
      ]);
      const answer = deepResearchService(model).answer({
        question: "Tides?",
        mode: "deep-research",
        researchState: new MemoryResearchState(),
        includeContextDiagnostics: true,
      });
      const events = await collectAsync(answer);
      const last = events.at(-1);
      return last?.type === "complete" ? last.answer.contextDiagnostics : undefined;
    };

    const planned = await turn({ status: "ready", assumptions: ["Plain reading"] });
    expect(planned?.prompt?.input[0]?.text).toBe("Tides?\n\nAssumptions:\n- Plain reading");
    const asked = await turn({
      status: "questions",
      assumptions: [],
      questions: [{ prompt: "Which?", suggestions: [] }],
    });
    expect(asked?.deepResearch?.phaseAfter).toBe("awaiting-clarification");
    expect(asked).not.toHaveProperty("prompt");

    const events: string[] = [];
    let failureContext: ContextDiagnostics | undefined;
    let calls = 0;
    const failing = deepResearchService({
      listModels: async () => [],
      async *streamChat() {
        if (++calls > 1) throw new Error("provider down");
        yield {
          content: JSON.stringify({ status: "ready", assumptions: [] }),
          isComplete: true,
        };
      },
    }).answer({
      question: "Tides?",
      mode: "deep-research",
      researchState: new MemoryResearchState(),
      includeContextDiagnostics: true,
    });
    await expect(
      (async () => {
        for await (const event of failing) {
          events.push(event.type);
          if (event.type === "context") failureContext = event.diagnostics;
        }
      })(),
    ).rejects.toThrow("The plan could not be generated");
    expect(events.at(-1)).toBe("context");
    expect(failureContext?.prompt?.input[0]?.text).toBe("Tides?");
  });

  it("rejects an over-long question readably before any state commit", async () => {
    const port = new MemoryResearchState();
    const model = new FakeChatModel();
    const answer = deepResearchService(model).answer({
      question: "q".repeat(20_001),
      mode: "deep-research",
      researchState: port,
    });
    await expect(collectAsync(answer)).rejects.toMatchObject({
      message: "The research question is too long; keep it under 20,000 characters.",
      details: { reason: "research-input-too-long" },
    });
    expect(port.commits).toHaveLength(0);
  });

  it("rejects an over-long plain-text decision readably, named by its pending decision", async () => {
    const asking = {
      ...pendingResearch(),
      phase: "awaiting-clarification" as const,
      plan: null,
      pending: { decisionId: "decision-c", kind: "clarification" as const, artifactRevision: 1 },
      brief: {
        questions: [{ questionId: "question-1", prompt: "Q?", suggestions: [] }],
        answers: {},
        assumptions: [],
      },
    };
    const rows: [ResearchState, string][] = [
      [pendingResearch(), "The research plan instruction is too long"],
      [asking, "The research clarification reply is too long"],
    ];
    for (const [state, message] of rows) {
      const port = new MemoryResearchState();
      port.commits.push(state);
      const answer = deepResearchService(new FakeChatModel()).answer({
        question: "i".repeat(4001),
        mode: "deep-research",
        researchState: port,
      });
      await expect(collectAsync(answer)).rejects.toThrow(message);
      expect(port.commits).toHaveLength(1);
    }
  });

  it("refuses a report from collected results that has nothing to write up, without a commit or model call", async () => {
    const paused = pausedResearch();
    const collected: ResearchState = {
      ...paused,
      executions: paused.executions.map((execution, index) =>
        index === 0
          ? {
              ...execution,
              state: "completed",
              finding: { text: "Found tides", citationTokens: [], partial: false },
            }
          : execution,
      ),
    };
    const rows: [ResearchState, string][] = [
      [paused, paused.researchId],
      [{ ...collected, pending: pausedResearch(true).pending }, paused.researchId],
      [collected, "research-other"],
      [{ ...collected, phase: "completed" }, paused.researchId],
    ];
    for (const [state, researchId] of rows) {
      const port = new MemoryResearchState();
      port.commits.push(state);
      const model = new FakeChatModel();
      const answer = deepResearchService(model).answer({
        question: "Report",
        mode: "deep-research",
        researchState: port,
        research: { type: "report", researchId },
      });
      await expect(collectAsync(answer)).rejects.toMatchObject({
        message: "There is nothing to write a report from yet.",
        details: { reason: "research-report-unavailable" },
      });
      expect(port.commits).toHaveLength(1);
      expect(model.requests).toHaveLength(0);
    }
  });
});

function staleTurn(state: ResearchState, payload: unknown, model = new FakeChatModel()) {
  const port = new MemoryResearchState();
  port.commits.push(state);
  const answer = deepResearchService(model).answer({
    question: "Decide",
    mode: "deep-research",
    researchState: port,
    research: {
      type: "decision",
      decision: {
        researchId: state.researchId,
        decisionId: "decision-stale",
        expectedRevision: state.revision,
        payload,
      },
    },
  });
  return { port, model, events: collectAsync(answer) };
}

function withAttempts(state: ResearchState, branchAttempts: number): ResearchState {
  const budget = state.budget!;
  return { ...state, budget: { ...budget, consumed: { ...budget.consumed, branchAttempts } } };
}

describe("deep research stale plan", () => {
  it("asks about an old plan on continue without contacting the model", async () => {
    const port = new MemoryResearchState();
    const paused = pausedResearch();
    port.commits.push(paused);
    const model = new FakeChatModel();
    await collectAsync(
      deepResearchService(model).answer({
        question: "Continue",
        mode: "deep-research",
        researchState: port,
        research: { type: "continue", researchId: paused.researchId },
      }),
    );
    expect(port.commits.at(-1)!.pending?.kind).toBe("stale-plan");
    expect(model.requests).toHaveLength(0);
  });

  it("writes an unwritten report of an old plan again without asking about its age", async () => {
    const port = new MemoryResearchState();
    const unwritten: ResearchState = {
      ...collectedResearch(),
      reportFailure: "The report came back empty.",
    };
    port.commits.push(unwritten);
    await collectAsync(
      deepResearchService(new FakeChatModel([{ content: "Report.", isComplete: true }])).answer({
        question: "Continue",
        mode: "deep-research",
        researchState: port,
        research: { type: "continue", researchId: unwritten.researchId },
      }),
    );
    expect(port.commits.map((state) => state.pending)).not.toContainEqual(
      expect.objectContaining({ kind: "stale-plan" }),
    );
    expect(port.commits.at(-1)).toMatchObject({ phase: "completed", reportFailure: undefined });
  });

  it("continues anyway by clearing the decision and running the research", async () => {
    const { port, events } = staleTurn(pausedResearch(true), { action: "continue" });
    await events;
    expect(port.commits[1]).toMatchObject({ pending: null, phase: "gathering" });
    expect(port.commits.at(-1)!.phase).toBe("completed");
  });

  it("replans at the stored counter cap with no executions, no report review and the same budget", async () => {
    const paused: ResearchState = {
      ...withAttempts(pausedResearch(true, { generationsUsed: 3 }), 11),
      review: initialPlanReview(),
      phase: "reviewing",
      reportReview: { draft: "Draft", concise: false, cut: false, rounds: [], done: false },
    };
    const model = new FakeChatModel([{ content: planReply(), isComplete: true }]);
    const { port, events } = staleTurn(paused, { action: "replan" }, model);
    await events;
    expect(port.commits.at(-1)).toMatchObject({
      phase: "awaiting-approval",
      executions: [],
      review: null,
      reportReview: null,
      budget: { consumed: paused.budget!.consumed },
      plan: { approvedAt: null, revision: paused.plan!.revision + 1, generationsUsed: 3 },
    });
    expect(model.requests[0]?.messages.at(-1)?.content).toBe(paused.question);
  });

  it("cancels the research from the stale-plan decision", async () => {
    const { port, events } = staleTurn(pausedResearch(true), { action: "cancel" });
    await events;
    expect(port.commits.at(-1)!.phase).toBe("cancelled");
  });

  it("refuses a replan it cannot run and a malformed choice without spending a generation", async () => {
    const closed = pausedResearch(true, { generationsUsed: 3 });
    const rows = [
      [
        {
          ...closed,
          budget: { ...closed.budget!, closed: { reason: "exhausted", dimension: "searches" } },
        },
        { action: "replan" },
        "The research budget is closed, so a new plan could not run; continue or cancel instead.",
        "research-generation-limit",
      ],
      [
        withAttempts(closed, 12),
        { action: "replan" },
        "The research has spent more than this depth allows; continue or cancel instead.",
        "research-generation-limit",
      ],
      [closed, { action: "later" }, "The decision is malformed.", "research-invalid-decision"],
    ] as const;
    for (const [state, payload, message, reason] of rows) {
      const { port, model, events } = staleTurn(state, payload);
      await expect(events, message).rejects.toMatchObject({ message, details: { reason } });
      expect(port.commits).toHaveLength(1);
      expect(model.requests).toHaveLength(0);
    }
  });
});

describe("main branch runner findings", () => {
  it("lists only the citations left after the cut and charges only the notes it read", async () => {
    const kept = retrieved("chunk-kept-1", markdownSource("a.md"), "Kept");
    const cut = retrieved("chunk-cut-2", markdownSource("b.md"), "Cut");
    const runner = new MainBranchRunner({
      engine: {
        run: async () => ({
          answerText: `Kept [${kept.id}]. ${"x".repeat(30_000)} Cut [${cut.id}].`,
          snapshot: {
            evidence: [kept, cut, retrieved("web-1", webSource("https://e.test/unread"), "W")],
            citations: [],
            provenance: [
              { evidenceId: kept.id, calls: [{ callId: "c1", tool: "read_note" as const }] },
              { evidenceId: cut.id, calls: [{ callId: "c2", tool: "search_index" as const }] },
              { evidenceId: "web-1", calls: [{ callId: "c3", tool: "search_web" as const }] },
            ],
          },
        }),
      },
      sources: {},
      web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
      chatScope: "indexOnly",
      branches: pendingResearch().plan!.branches,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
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
      modelRounds: 2,
      searches: 2,
    };
    const finding = await runner.run(work, allocation, new AbortController().signal);
    expect(finding.text).toHaveLength(30_000);
    expect(finding.citationTokens).toEqual([kept.id]);
    expect(finding.unreadSources).toEqual(["https://e.test/unread"]);
    expect(runner.usage("w-1")).toMatchObject({ evidenceItems: 1, fetches: 1 });
  });

  it("counts the cited pages it never opened under the ids the source registry gave them", async () => {
    const opened = retrieved("web-opened", webSource("https://e.test/opened"), "Opened page");
    const unread = retrieved(
      "web-unread",
      webSource("https://e.test/unread?api_key=fake-snapshot-key&chapter=7"),
      "Search hit",
    );
    const runner = new MainBranchRunner({
      engine: {
        run: async () => ({
          answerText: `Read [${opened.id}]. Not read [${unread.id}].`,
          unreadWebEvidence: {
            count: 3,
            urls: [
              "https://e.test/trimmed?sessionToken=fake-transient-key",
              "https://e.test/unread?api_key=fake-duplicate-key&chapter=7",
              "https://127.0.0.1/private",
            ],
          },
          snapshot: {
            evidence: [opened, unread],
            citations: [],
            provenance: [
              { evidenceId: opened.id, calls: [{ callId: "c1", tool: "fetch_web_page" as const }] },
              { evidenceId: unread.id, calls: [{ callId: "c2", tool: "search_web" as const }] },
            ],
          },
        }),
      },
      sources: {},
      web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
      chatScope: "indexOnly",
      branches: pendingResearch().plan!.branches,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      registerAnswer: (answer) => {
        const registered = registerConversationEvidence(
          createConversationSourceRegistry(),
          answer.evidence ?? [],
          answer.createdAt,
        );
        return bindAnswerToConversationRegistry(
          answer,
          registered.registry,
          registered.revisionIdByEvidenceId,
        );
      },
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
      modelRounds: 2,
      searches: 2,
    };

    const finding = await runner.run(work, allocation, new AbortController().signal);

    expect(finding.citationTokens).toHaveLength(2);
    expect(finding.citedUnreadSources).toBe(1);
    expect(finding.unreadCitedTokens).toEqual(finding.citationTokens.slice(1));
    expect(finding.unreadSourceCount).toBe(3);
    expect(finding.unreadSources).toEqual([
      "https://e.test/unread?api_key=%5Bredacted%5D&chapter=7",
      "https://e.test/trimmed?sessionToken=%5Bredacted%5D",
    ]);
    expect(JSON.stringify(finding)).not.toMatch(/fake-(?:snapshot|transient|duplicate)-key/u);
  });

  it("gives each run its own page cache, closes it after a failure, and widens the output budget", async () => {
    const opened: { closed: boolean }[] = [];
    const budgets: unknown[] = [];
    const contexts: unknown[] = [];
    const pageCaches = {
      openRun: () => {
        const cache = {
          closed: false,
          maxPageChars: 1,
          put: () => undefined,
          get: () => undefined,
          list: () => [],
          close: () => {
            cache.closed = true;
          },
        };
        opened.push(cache);
        return cache;
      },
    } as unknown as ChatPageCaches;
    let fail = false;
    const runner = new MainBranchRunner({
      engine: {
        run: async (input) => {
          budgets.push(input.budget);
          contexts.push(input.toolContext);
          if (fail) throw new Error("model failed");
          return {
            answerText: "Plain answer.",
            snapshot: { evidence: [], citations: [], provenance: [] },
          };
        },
      },
      sources: {},
      web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
      pageCaches,
      chatScope: "indexOnly",
      branches: pendingResearch().plan!.branches,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    const work = {
      workId: "w-1",
      branchId: "branch-1",
      cycle: 1,
      kind: "gather" as const,
      task: "T",
    };
    const allocation = (attempt: number) => ({
      workId: "w-1",
      branchId: "branch-1",
      attempt,
      modelRounds: 2,
      searches: 2,
    });
    await runner.run(work, allocation(1), new AbortController().signal);
    await runner.run(work, allocation(1), new AbortController().signal);
    fail = true;
    await expect(runner.run(work, allocation(2), new AbortController().signal)).rejects.toThrow(
      "model failed",
    );
    expect(opened).toHaveLength(3);
    expect(new Set(opened).size).toBe(3);
    expect(opened.every((cache) => cache.closed)).toBe(true);
    expect(contexts[0]).toHaveProperty("pageCache");
    expect(budgets[0]).toMatchObject({ maxResultChars: 120_000 });
  });

  it("cuts a finding whose stored encoding would exceed the byte bound and records the cut", () => {
    const bounded = boundFindingText("\u0001".repeat(20_000));
    expect(new TextEncoder().encode(JSON.stringify(bounded.text)).length).toBeLessThanOrEqual(
      48 * 1024,
    );
    expect(bounded.text.length).toBeGreaterThan(8_000);
    expect(boundFindingText("\u6f6e".repeat(20_000)).omittedChars).toBe(3_617);
    expect(boundFindingText("Whole.")).toEqual({ text: "Whole." });
  });
});

describe("research report citations", () => {
  it("sends redacted gather context and gives the report only tokens that resolve", async () => {
    const objective = "Compare tidal patterns. ".repeat(110);
    const expectedOutput = `${"e".repeat(55)} "secret": "${"fake-output ".repeat(80)}"`;
    const plan = researchPlan(
      [researchBranch(1, { task: "t".repeat(4_000), objectives: [objective], expectedOutput })],
      "balanced",
      { approvedAt: "2026-01-01T00:00:00.000Z", objectives: [objective] },
    );
    const start: ResearchState = {
      ...pendingResearch(plan),
      question: `${"q".repeat(970)} "password": "${"fake-password ".repeat(12)}"`,
      phase: "gathering",
      pending: null,
      executions: initialExecutions(plan),
    };
    let task = "";
    const findings: unknown[] = [];
    const synthesis = {
      draft: async (input: { findings: unknown[] }) => {
        findings.push(...input.findings);
        return { raw: "Report", cut: false };
      },
      finalize: () => ({ markdown: "Report", removedTokens: 0 }),
    } as unknown as ReportSynthesisService;
    const result = await runResearch(start, {
      port: new MemoryResearchState(),
      runner: {
        path: "main",
        run: async (work) => {
          task = work.task;
          return {
            text: "Tides [source-1:revision-1] and waves [source-2:revision-2].",
            citationTokens: ["source-1:revision-1", "source-2:revision-2"],
            partial: false,
          };
        },
      },
      synthesis,
      labels: ENGLISH_RESEARCH_LABELS,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      setTimer: () => () => undefined,
      createId: (prefix) => `${prefix}-1`,
      onState: () => undefined,
      onStatus: () => undefined,
    });
    expect(task).toContain('"password": "[redacted]"');
    expect(task).toContain('"secret": "[redacted]"');
    expect(task).not.toContain("fake-password");
    expect(task).not.toContain("fake-output");
    expect(result.state.question).toBe(start.question);
    expect(result.state.plan?.branches[0]?.expectedOutput).toBe(expectedOutput);
    expect(findings).toEqual([
      { title: expect.any(String), text: "Tides  and waves.", tokens: [] },
    ]);
    expect(result.report).toMatchObject({ quality: "complete", verification: null });
    expect(result.report!.markdown).toContain("Report");
    expect(result.report!.stats!.removedCitations).toBe(2);
  });
});
