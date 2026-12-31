import type { ResearchRequest } from "@application/contracts/research";
import type { ResearchServiceOptions } from "@application/use-cases/research";
import type {
  SubAgentExecutionPort,
  SubAgentSessionManagerContext,
} from "@application/ports/subAgent";
import { ResearchScopeRouter } from "@application/use-cases/research/deep-research";
import type { SavedChatSettings } from "@core/chat/savedChat";
import {
  createConversationSourceRegistry,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { researchBranch, researchPlan } from "../support/deepResearch";
import { collectAsync, eventually, settle } from "../support/async";
import { chatInput } from "../support/chatDocuments";
import { realSubAgentChat, startResearchTurn } from "../support/chatSubAgentWiring";
import {
  BranchModelRounds,
  CitingReportModel,
  collectedResearch,
  MemoryResearchState,
  deepResearchService,
  gatheringResearch,
  researchTurn,
  tidesNoteTools,
} from "../support/deepResearch";
import { markdownSource, retrieved } from "../support/factories";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { FakeRetriever } from "../support/researchFakes";
import {
  MCP_INDEXED_SOURCE_READING_INSTRUCTION,
  DEEP_RESEARCH_SCHEMA,
  splitBranchTask,
  validateResearchSection,
  type ResearchState,
} from "@core/research/deepResearch";
import { harness as mcpHarness, TOOL } from "../support/mcpThinkingHarness";
import { fakeParentRun } from "../support/subAgentSessions";
import { setupChatWebPages } from "../support/chatWebPages";
import type { ModelRoundProvider } from "@core/agent";

const PARALLEL = { calls: true, choiceRequired: true, choiceSpecific: true, parallelCalls: true };

const SETTINGS: SavedChatSettings = {
  chatModelProfileId: "model",
  searchMode: "indexOnly",
  researchMode: "deep-research",
};

function retriever() {
  return new FakeRetriever({
    chunks: [
      retrieved("chunk-tides-1", markdownSource("Notes/tides.md"), "The moon causes tides."),
    ],
    citations: [],
    usedFallback: false,
  });
}

function researchRun(
  request: ResearchRequest,
  state: ResearchState,
  rounds: BranchModelRounds,
  signal?: AbortSignal,
  options: Partial<ResearchServiceOptions> = {},
) {
  const port = new MemoryResearchState();
  port.commits.push(state);
  const model = new CitingReportModel();
  const events = collectAsync(
    deepResearchService(model, {
      retriever: retriever(),
      modelRound: rounds,
      now: () => new Date("2026-01-01T01:00:00.000Z"),
      ...options,
    }).answer({
      ...request,
      mode: "deep-research",
      researchState: port,
      ...(signal ? { signal } : {}),
    }),
  );
  return { port, model, events };
}

describe("deep research branches as child sessions", () => {
  it("runs two branches in one child session each and cites and quotes their imported evidence", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(
      researchPlan(
        [researchBranch(1), researchBranch(2, { task: "token:x;".repeat(500) })],
        "balanced",
      ),
    );
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const rounds = new BranchModelRounds();
    rounds.closing = (task, id) =>
      task.includes("aspect 1")
        ? `\n\nKEY CLAIMS\n- The moon matters [${id}] || "The moon causes tides."`
        : "";
    const run = researchRun(request, state, rounds);
    await run.events;
    const final = run.port.commits.at(-1)!;
    expect(final.phase).toBe("completed");
    const sessions = Object.values(final.sessionByBranch);
    expect(Object.keys(final.sessionByBranch)).toEqual(["branch-1", "branch-2"]);
    expect(new Set(sessions).size).toBe(2);
    const settled = run.port.commits.find((entry) => entry.phase === "synthesizing")!.executions;
    expect(settled.map((entry) => [entry.path, entry.runRef?.sessionId])).toEqual([
      ["sub-agent", sessions[0]],
      ["sub-agent", sessions[1]],
    ]);
    const tokens = settled.flatMap((entry) => entry.finding!.citationTokens);
    expect(tokens).toHaveLength(2);
    expect(request.resolveEvidence!(tokens)).toHaveLength(1);
    expect(tokens[0]).toMatch(/:revision-\d+$/u);
    expect(settled.map((entry) => entry.finding!.claims)).toEqual([
      [
        {
          text: "The moon matters",
          citationTokens: [tokens[0]],
          quote: "The moon causes tides.",
          quoteTokens: [tokens[0]],
        },
      ],
      undefined,
    ]);
    expect(final.report!.markdown).toContain(`Fact [${tokens[0]}].`);
  });

  it("hands a dependant the claims of its predecessor and cites their source from its marker", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(
      researchPlan(
        [
          researchBranch(1),
          researchBranch(2, { dependsOn: ["branch-1"], handoffFrom: ["branch-1"] }),
        ],
        "balanced",
      ),
    );
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const rounds = new BranchModelRounds();
    rounds.closing = (task, id) =>
      task.includes("aspect 2")
        ? ` Compare [${id}][{{prior 1}}].\n\nKEY CLAIMS\n- The moon leads [{{prior 1}}] || "The moon causes tides."`
        : `\n\nKEY CLAIMS\n- The moon matters [${id}] || "The moon causes tides."`;
    const sources: FakeRetriever = new FakeRetriever(() => {
      const second = sources.requests.at(-1)!.query.includes("aspect 2");
      return {
        chunks: [
          second
            ? retrieved("chunk-sun-2", markdownSource("Notes/sun.md"), "The sun adds a force.")
            : retrieved(
                "chunk-tides-1",
                markdownSource("Notes/tides.md"),
                "The moon causes tides.",
              ),
        ],
        citations: [],
        usedFallback: false,
      };
    });

    const run = researchRun(request, state, rounds, undefined, { retriever: sources });
    await run.events;

    const final = run.port.commits.at(-1)!;
    const [first, second] = run.port.commits.find(
      (entry) => entry.phase === "synthesizing",
    )!.executions;
    const upstream = first!.finding!.citationTokens[0]!;
    const own = second!.finding!.citationTokens[0]!;
    expect(rounds.tasks[1]).toContain(
      "\n> The moon matters {{prior 1}} || The moon causes tides.\n</earlier>\n\n",
    );
    expect(rounds.tasks[1]).not.toContain(upstream);
    const received = rounds.tasks[1]!;
    expect(splitBranchTask(received, received).map(({ kind, title }) => title ?? kind)).toEqual([
      "task",
      "objectives",
      "expected-output",
      "handoff-rules",
      "Branch 1",
      "claims-format",
      "data-table-format",
      "source-reading",
      "language",
    ]);
    expect(own).not.toBe(upstream);
    expect(second!.finding!.citationTokens).toEqual([own, upstream]);
    expect(second!.finding!.text).toContain(`Compare [${own}] [${upstream}].`);
    expect(second!.finding!.claims).toEqual([
      {
        text: "The moon leads",
        citationTokens: [upstream],
        quote: "The moon causes tides.",
        quoteTokens: [upstream],
      },
    ]);
    expect(final.report!.markdown).toContain(`Fact [${upstream}].`);
    expect(final.report!.stats!.removedCitations).toBe(0);
  });

  it("offers the chat's MCP tools to branches routed to child sessions and lets their calls reach the server", async () => {
    const tracker = mcpHarness();
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const rounds = new BranchModelRounds();
    rounds.tool = TOOL;
    const offered: string[] = [];
    const runRound = rounds.runRound.bind(rounds);
    rounds.runRound = (round) => {
      offered.push(...(round.tools ?? []).map((tool) => tool.function.name));
      return runRound(round);
    };
    const run = researchRun({ ...request, mcp: tracker.mcp }, state, rounds);
    await run.events;
    const final = run.port.commits.at(-1)!;
    expect(final.executions.map((entry) => entry.path)).toEqual(["sub-agent"]);
    expect(offered.filter((name) => name.startsWith("mcp_"))).toContain(TOOL);
    expect(tracker.calls()).toHaveLength(1);
  });

  it("cites the result of a search server from a child branch in the report as that server's source, read and not withheld", async () => {
    const tracker = mcpHarness({ role: "web-search", toolText: "Tides follow the moon." });
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const rounds = new BranchModelRounds();
    rounds.tool = TOOL;
    const run = researchRun({ ...request, mcp: tracker.mcp }, state, rounds);
    await run.events;

    const final = run.port.commits.at(-1)!;
    const finding = final.executions[0]!.finding!;
    const [token] = finding.citationTokens;
    const [source] = request.resolveEvidence!([token!]);
    expect(final.executions.map((entry) => entry.path)).toEqual(["sub-agent"]);
    expect(source!.source).toMatchObject({
      kind: "web",
      mcp: { serverName: "Трекер задач (tracker)" },
    });
    expect(finding.unreadCitedTokens ?? []).not.toContain(token);
    expect(finding.text).not.toContain("[source unavailable]");
    expect(final.report!.markdown).toContain(`[${token}]`);
    expect(final.report!.markdown).not.toContain("[source unavailable]");
    expect(tracker.mcp.fullResult("call-1")).toBeUndefined();
  });

  it("lets a child branch of an Index chat save a search server's result with add_to_index, read it with search_index and cite it as that server's source", async () => {
    const tracker = mcpHarness({
      role: "web-search",
      toolText: "Tides follow the moon, says the almanac.",
    });
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const pages = setupChatWebPages();
    pages.settings.embedding = null;
    const offered = new Set<string>();
    const prompts = new Set<string>();
    const tasks = new Set<string>();
    const rounds: ModelRoundProvider = {
      listModels: async () => ["model"],
      runRound: async (round) => {
        prompts.add(String(round.messages[0]?.content));
        for (const message of round.messages) {
          if (message.role === "user") tasks.add(String(message.content));
        }
        for (const tool of round.tools ?? []) offered.add(tool.function.name);
        const results = round.messages.filter((message) => message.role === "tool");
        const last = String(results.at(-1)?.content);
        const pick = (field: string, value = '[^"]+') =>
          new RegExp(`"${field}":"(${value})"`, "u").exec(last)?.[1] ?? "missing";
        const call = [
          { name: TOOL, arguments: { query: "tides" } },
          { name: "add_to_index", arguments: { resultId: pick("resultId") } },
          { name: "search_index", arguments: { query: "almanac" } },
        ][results.length];
        return call
          ? {
              items: [{ type: "toolCall", call: { id: `call-${results.length}`, ...call } }],
              stopReason: "tool_calls",
            }
          : {
              items: [
                {
                  type: "text",
                  text: `The almanac ties tides to the moon [${pick("evidenceId", 'web:[^"]+')}].`,
                },
              ],
              stopReason: "complete",
            };
      },
    };
    const run = researchRun(
      { ...request, mcp: tracker.mcp },
      state,
      rounds as BranchModelRounds,
      undefined,
      {
        webPages: pages.pages,
      },
    );
    await run.events;

    const final = run.port.commits.at(-1)!;
    const finding = final.executions[0]!.finding!;
    const [token] = finding.citationTokens;
    const [source] = request.resolveEvidence!([token!]);
    expect(final.executions.map((entry) => entry.path)).toEqual(["sub-agent"]);
    expect([...offered]).toEqual(expect.arrayContaining(["add_to_index", "search_index"]));
    expect(offered.has("search_web")).toBe(false);
    expect([...tasks].join("")).toContain(MCP_INDEXED_SOURCE_READING_INSTRUCTION);
    expect([...tasks].join("")).not.toContain("fetch_web_page");
    expect([...prompts].join("")).toContain("A long result is saved there on its own");
    expect(source!.source).toMatchObject({
      kind: "web",
      mcp: { serverName: "Трекер задач (tracker)" },
    });
    expect(source!.text).toContain("almanac");
    expect(finding.unreadCitedTokens ?? []).not.toContain(token);
    expect(finding.text).not.toContain("[source unavailable]");
    expect(final.report!.markdown).toContain(`[${token}]`);
    expect(final.report!.markdown).not.toContain("[source unavailable]");
    expect(await pages.pages.list()).toHaveLength(1);
  });

  it.each(["none", "indexAndWeb"] as const)(
    "runs the branches of a saved %s chat with nothing built on child sessions that offer only the MCP server, and keeps mcpOnly out of the stored research",
    async (searchMode) => {
      const tracker = mcpHarness();
      const chat = realSubAgentChat(new MemoryFileSystem());
      const session = chat.manager.createSession({ ...SETTINGS, searchMode });
      const state = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
      const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
      const rounds = new BranchModelRounds();
      rounds.tool = TOOL;
      const prompts: string[] = [];
      const offered: string[] = [];
      const runRound = rounds.runRound.bind(rounds);
      rounds.runRound = (round) => {
        prompts.push(String(round.messages[0]?.content));
        offered.push(...(round.tools ?? []).map((tool) => tool.function.name));
        return runRound(round);
      };
      const run = researchRun(
        { ...request, searchMode, mcp: tracker.mcp },
        state,
        rounds,
        undefined,
        {
          retriever: undefined,
        },
      );
      await run.events;

      const final = run.port.commits.at(-1)!;
      expect(final.phase).toBe("completed");
      expect(final.executions.map((entry) => entry.path)).toEqual(["sub-agent"]);
      expect(tracker.calls()).toHaveLength(1);
      expect(JSON.stringify(run.port.commits)).not.toContain("mcpOnly");
      expect(offered.every((name) => name.startsWith("mcp_"))).toBe(true);
      expect(prompts[0]).toContain("Web is OFF");
      expect(prompts[0]).toContain("Local index is OFF");
    },
  );

  it("sends the second MCP call of two parallel child branches only after the first is answered", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const tracker = mcpHarness({
      script: {
        respond: async (request) => {
          if (request.body?.method === "tools/call") await gate;
          return undefined;
        },
      },
    });
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(
      researchPlan([researchBranch(1), researchBranch(2)], "balanced"),
    );
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const rounds = new BranchModelRounds();
    rounds.tool = TOOL;
    const run = researchRun({ ...request, mcp: tracker.mcp }, state, rounds, undefined, {
      toolCapabilities: PARALLEL,
    });

    await eventually(() => expect(rounds.startedRounds).toBe(2));
    await settle();
    expect(tracker.calls()).toHaveLength(1);
    release();
    await run.events;

    expect(tracker.calls()).toHaveLength(2);
  });

  it("holds the MCP call of a child run behind the call of a main-path branch of the same turn", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const tracker = mcpHarness({
      script: {
        respond: async (request) => {
          if (request.body?.method === "tools/call") await gate;
          return undefined;
        },
      },
    });
    let delegated: SubAgentExecutionPort | undefined;
    const state = gatheringResearch(researchPlan([researchBranch(1)], "balanced"));
    const rounds = new BranchModelRounds();
    rounds.tool = TOOL;
    const run = researchRun(
      {
        question: "Tides?",
        searchMode: "indexOnly",
        research: { type: "continue", researchId: state.researchId },
        subAgentParent: {
          ...fakeParentRun().parent,
          bindExecution: (execution) => (delegated = execution),
        },
        mcp: tracker.mcp,
      },
      state,
      rounds,
    );
    await eventually(() => expect(tracker.calls()).toHaveLength(1));

    const child = delegated!.run({
      sessionId: "child",
      runId: "run",
      attempt: 1,
      task: "Look it up",
      sourcePolicy: {
        searchMode: "indexOnly",
        contextPaths: [],
        indexScope: "all-allowed",
        allowActiveFile: false,
        allowNoteMutation: false,
      },
      resources: [],
      limits: { maxRounds: 2, maxResultChars: 30_000, maxSearches: 2 },
      priorContext: {
        summary: null,
        previousResult: null,
        partialSummary: null,
        continuesPartial: false,
        priorEvidence: [],
        priorEvidenceItems: [],
      },
      signal: new AbortController().signal,
      observe: () => undefined,
      onObservation: () => undefined,
    });
    await eventually(() => expect(rounds.startedRounds).toBeGreaterThan(1));
    await settle();
    expect(tracker.calls()).toHaveLength(1);
    release();
    await Promise.all([run.events, child]);

    expect(tracker.calls().length).toBeGreaterThan(1);
  });

  it("sends the follow-up of a continued research to the branch session of the earlier turn", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(
      researchPlan([researchBranch(1), researchBranch(2)], "balanced"),
    );
    const rounds = new BranchModelRounds();
    rounds.hang.add("aspect 2");
    const stop = new AbortController();
    rounds.onHang = () => stop.abort();
    const first = await startResearchTurn(chat, session.sessionId, state.researchId);
    const stopped = researchRun(first.request, state, rounds, stop.signal);
    await expect(stopped.events).rejects.toMatchObject({ name: "AbortError" });
    chat.research.end(first.index);
    await settle();
    const paused = validateResearchSection(
      JSON.parse(JSON.stringify({ schema: 1, active: stopped.port.commits.at(-1), history: [] })),
    );
    const resumed = paused.ok ? paused.value.active! : state;
    const earlier = resumed.sessionByBranch["branch-2"];
    expect(earlier).toBeDefined();

    rounds.hang.clear();
    const second = await startResearchTurn(chat, session.sessionId, state.researchId);
    const run = researchRun(second.request, resumed, rounds);
    await run.events;

    const final = run.port.commits.at(-1)!;
    expect(final.phase).toBe("completed");
    expect(final.sessionByBranch).toEqual(resumed.sessionByBranch);
    expect(
      run.port.commits.find((entry) => entry.phase === "synthesizing")!.executions[1]!.runRef
        ?.sessionId,
    ).toBe(earlier);
    expect(await second.request.subAgentParent!.listSessions!()).toHaveLength(2);
  });

  it("builds a report in a fork when a copied branch references a missing child session", async () => {
    const { manager, repository, research } = realSubAgentChat(new MemoryFileSystem());
    const state = {
      ...gatheringResearch(researchPlan([researchBranch(1), researchBranch(2)], "balanced")),
      sessionByBranch: { "branch-1": "prior-child-session" },
    };
    const source = await repository.saveChat(
      chatInput({
        chatSettings: SETTINGS,
        researchSection: { schema: DEEP_RESEARCH_SCHEMA, active: state, history: [] },
      }),
    );
    const fork = await manager.forkChat({ chatId: source.id }, "Fork");
    if (!fork.ok) throw fork;
    const stored = (await repository.loadChat(fork.chatId))!;
    const session = manager.adoptChat(stored, SETTINGS);
    const copied =
      stored.deepResearch?.status === "ready" ? stored.deepResearch.section.active! : null;
    expect(copied?.sessionByBranch).toEqual(state.sessionByBranch);

    const { request, index } = await startResearchTurn(
      { manager, repository, research },
      session.sessionId,
      state.researchId,
    );
    const run = researchRun(request, copied!, new BranchModelRounds());
    await run.events;
    research.end(index);
    await settle();
    const final = run.port.commits.at(-1)!;
    expect(final.report?.completedBranches).toHaveLength(2);
    expect(final.sessionByBranch["branch-1"]).toBeTruthy();
    expect(final.sessionByBranch["branch-1"]).not.toBe("prior-child-session");
  });

  it("writes a full report from copied findings whose stored run reference has no child", async () => {
    const { manager, repository, research } = realSubAgentChat(new MemoryFileSystem());
    const at = "2026-05-15T00:00:00.000Z";
    const chunk = retrieved("tides", markdownSource("Notes/tides.md"), "The moon causes tides.");
    const { registry, revisionIdByEvidenceId } = registerConversationEvidence(
      createConversationSourceRegistry(),
      [chunk],
      at,
    );
    const citation = revisionIdByEvidenceId.get("tides")!;
    const collected = collectedResearch("balanced");
    const runRef = { sessionId: "prior-child-session", runId: "prior-run", resultRevision: 1 };
    const state: ResearchState = {
      ...collected,
      phase: "gathering",
      sessionByBranch: { "branch-1": runRef.sessionId },
      executions: collected.executions.map((execution) => ({
        ...execution,
        path: "sub-agent",
        runRef,
        finding: {
          text: `The moon causes tides [${citation}].`,
          citationTokens: [citation],
          partial: false,
        },
      })),
    };
    const source = await repository.saveChat(
      chatInput({
        chatSettings: SETTINGS,
        sourceRegistry: registry,
        researchSection: { schema: DEEP_RESEARCH_SCHEMA, active: state, history: [] },
      }),
    );
    const fork = await manager.forkChat({ chatId: source.id }, "Fork");
    if (!fork.ok) throw fork;
    const stored = (await repository.loadChat(fork.chatId))!;
    const copied =
      stored.deepResearch?.status === "ready" ? stored.deepResearch.section.active! : null;
    expect(copied?.executions[0]?.runRef).toEqual(runRef);
    expect(stored.subAgents).toBeUndefined();

    const session = manager.adoptChat(stored, SETTINGS);
    await manager.start(
      session.sessionId,
      researchTurn("Write a report", {
        type: "report",
        researchId: state.researchId,
      }),
    );
    await settle();
    const run = researchRun(research.requests[0]!, copied!, new BranchModelRounds());
    await run.events;
    research.end(0);
    await settle();

    const report = run.port.commits.at(-1)?.report;
    expect(report?.completedBranches).toHaveLength(1);
    expect(report?.markdown).toContain(`Fact [${citation}].`);
  });

  it("stops the children of both branch scopes on a user stop", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = gatheringResearch(
      researchPlan([researchBranch(1), researchBranch(2)], "balanced"),
    );
    const rounds = new BranchModelRounds();
    rounds.hang.add("aspect");
    const stop = new AbortController();
    let hanging = 0;
    rounds.onHang = () => {
      hanging += 1;
      if (hanging === 2) stop.abort(new DOMException("Stopped", "AbortError"));
    };
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const run = researchRun(request, state, rounds, stop.signal, { toolCapabilities: PARALLEL });
    await run.events.catch(() => undefined);
    await settle();

    const states = (await request.subAgentParent!.listSessions!()).map((entry) => entry.state);
    expect(states).toEqual(["interrupted", "interrupted"]);
  });

  it("admits the next branch while one runs after the evidence total is crossed", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const plan = researchPlan(
      [researchBranch(1), researchBranch(2), researchBranch(3)],
      "balanced",
    );
    const state = gatheringResearch({
      ...plan,
      limits: { ...plan.limits, evidenceItemsTotal: 1, childSessions: 2 },
    });
    const rounds = new BranchModelRounds();
    rounds.hang.add("aspect 2");
    rounds.tool = "read_note";
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const run = researchRun(request, state, rounds, undefined, {
      toolCapabilities: PARALLEL,
      noteTools: tidesNoteTools(),
    });
    await eventually(() =>
      expect(run.port.commits.at(-1)!.executions.map((entry) => entry.state)).toEqual([
        "completed",
        "running",
        "completed",
      ]),
    );
    rounds.releaseHangs();
    await run.events;

    const final = run.port.commits.find((entry) => entry.phase === "synthesizing")!;
    expect(final.budget!.closed).toBeNull();
    expect(final.budget!.consumed.evidenceItems).toBeGreaterThan(1);
    expect(final.executions.map((entry) => entry.state)).toEqual(Array(3).fill("completed"));
    expect(Object.keys(final.sessionByBranch)).toEqual(["branch-1", "branch-2", "branch-3"]);
  });

  it("holds a branch of a stored plan back until the one it depends on completes", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const plan = researchPlan(
      [researchBranch(1), researchBranch(2, { dependsOn: ["branch-1"] })],
      "balanced",
    );
    const state = gatheringResearch(plan);
    const rounds = new BranchModelRounds();
    rounds.hang.add("aspect 1");
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const run = researchRun(request, state, rounds, undefined, { toolCapabilities: PARALLEL });

    await eventually(() => expect(rounds.startedRounds).toBeGreaterThan(0));
    await settle();
    expect(run.port.commits.at(-1)!.executions[1]!.attempts).toBe(0);
    rounds.releaseHangs();
    await run.events;

    const final = run.port.commits.find((entry) => entry.phase === "synthesizing")!;
    expect(final.executions.map((entry) => entry.state)).toEqual(["completed", "completed"]);
  });

  it("never runs two model rounds at once on a provider without parallel requests", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const branches = [researchBranch(1), researchBranch(2), researchBranch(3)];
    const state = gatheringResearch(researchPlan(branches, "balanced"));
    const rounds = new BranchModelRounds();
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const run = researchRun(request, state, rounds);
    await run.events;

    expect(run.port.commits.at(-1)!.report?.completedBranches).toHaveLength(3);
    expect(rounds.peakConcurrentRounds).toBe(1);
  });

  it("gives a branch whose mapped session is refused a new child session within the same attempt", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem());
    const session = chat.manager.createSession(SETTINGS);
    const state = {
      ...gatheringResearch(researchPlan([researchBranch(1)], "balanced")),
      sessionByBranch: { "branch-1": "subagent-session-forged" },
    };
    const { request } = await startResearchTurn(chat, session.sessionId, state.researchId);
    const run = researchRun(request, state, new BranchModelRounds());
    await run.events;

    const final = run.port.commits.find((entry) => entry.phase === "synthesizing")!;
    expect(final.executions).toMatchObject([
      { state: "completed", path: "sub-agent", attempts: 1 },
    ]);
    expect(final.sessionByBranch["branch-1"]).not.toBe("subagent-session-forged");
    expect(final.budget!.consumed.branchAttempts).toBe(1);
    expect(final.budget!.consumed.modelRounds).toBe(2);
  });

  it("revokes the branch grants of a research run when its parent run closes", async () => {
    let context: SubAgentSessionManagerContext | null = null;
    const chat = realSubAgentChat(new MemoryFileSystem(), (captured) => (context = captured));
    const session = chat.manager.createSession(SETTINGS);
    const { request, index } = await startResearchTurn(chat, session.sessionId, "research-1");
    const plan = researchPlan([researchBranch(1)], "balanced");
    request.subAgentResearch!.attachBudget(
      Object.assign(new ResearchScopeRouter(), { researchId: "research-1" }),
    );
    const allocation = {
      workId: "w-1",
      branchId: "branch-1",
      attempt: 1,
      modelRounds: 3,
      searches: 4,
    };
    request.subAgentResearch!.delegator(plan.branches[0]!, allocation);
    const grantId = `grant-${request.subAgentParent!.parentRunId}-research-branch-1-1`;
    const during = context!.resolveGrant(grantId);

    chat.research.end(index);
    await settle();

    expect(during?.budgetPolicy).toEqual({
      type: "required-scope",
      scopeId: "research:research-1:branch-1",
    });
    expect(context!.resolveGrant(grantId)).toBeNull();
  });
});
