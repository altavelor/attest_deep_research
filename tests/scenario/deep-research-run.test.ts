import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";
import type { ImageSearchRegistry } from "@application/ports";
import { formatResearchAnswerNote } from "@application/use-cases/research";
import type { ResearchRequest, ResearchStreamEvent } from "@application/contracts/research";
import {
  ENGLISH_RESEARCH_LABELS,
  emptyBudgetState,
  validateResearchSection,
  type ResearchState,
} from "@core/research/deepResearch";
import {
  CONCISE_REPORT_INSTRUCTION,
  MAX_REPORT_OUTPUT_TOKENS,
} from "@application/use-cases/research/deep-research/ReportSynthesisService";
import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import {
  bindAnswerToConversationRegistry,
  createConversationSourceRegistry,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import type { ChatWebPages, SubAgentExecutionPort } from "@application/ports";
import { createResearchToolRegistry } from "@adapters/research-tools";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { fakeParentRun } from "../support/subAgentSessions";
import { collectAsync, settle } from "../support/async";
import { diagnosticsHtml } from "../support/chatReport";
import { callRound, harness as mcpHarness, TOOL } from "../support/mcpThinkingHarness";
import type { ModelRoundProvider } from "@core/agent";
import {
  BranchModelRounds,
  MemoryResearchState,
  PlanAndReportModel,
  planReply,
  ResearchRegistry,
  deepResearchService,
} from "../support/deepResearch";
import { fixedNow, markdownSource, retrieved } from "../support/factories";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { imageSearchSource, providerImage } from "../support/imageSearch";
import { FakeRetriever, FakeSearchProvider, scriptedModelRounds } from "../support/researchFakes";

const retriever = () =>
  new FakeRetriever({
    chunks: [
      retrieved(
        "chunk-tides-1",
        markdownSource("Notes/tides.md"),
        "The moon pulls the oceans and causes tides twice a day.",
      ),
    ],
    citations: [],
    usedFallback: false,
  });

interface Harness {
  model: PlanAndReportModel;
  rounds: ModelRoundProvider;
  registry: ResearchRegistry;
  imageSearch?: ImageSearchRegistry;
  webSearch?: boolean;
  noIndex?: boolean;
  searchMode?: ResearchRequest["searchMode"];
  webPages?: ChatWebPages;
  timer?: (delayMs: number, callback: () => void) => () => void;
  parallelCalls?: boolean;
}

function branchRounds(harness: Harness): BranchModelRounds {
  return harness.rounds as BranchModelRounds;
}

function answer(harness: Harness, request: Omit<ResearchRequest, "mode">) {
  return collectAsync(
    deepResearchService(harness.model, {
      retriever: harness.noIndex ? undefined : retriever(),
      modelRound: harness.rounds,
      ...(harness.webPages ? { webPages: harness.webPages } : {}),
      ...(harness.imageSearch ? { imageSearch: harness.imageSearch } : {}),
      ...((harness.webSearch ?? harness.imageSearch !== undefined)
        ? { searchProvider: new FakeSearchProvider() }
        : {}),
      ...(harness.timer ? { researchTimer: harness.timer } : {}),
      ...(harness.parallelCalls
        ? {
            toolCapabilities: {
              calls: true,
              choiceRequired: true,
              choiceSpecific: true,
              parallelCalls: true,
            },
          }
        : {}),
    }).answer({
      searchMode: harness.searchMode,
      ...request,
      mode: "deep-research",
      finalizeAnswer: harness.registry.finalizeAnswer,
      resolveEvidence: harness.registry.resolveEvidence,
    }),
  );
}

async function approvedResearch(harness: Harness) {
  const port = new MemoryResearchState();
  await answer(harness, { question: "Tides?", researchState: port });
  const pending = port.commits.at(-1)!;
  const decision = {
    type: "decision" as const,
    decision: {
      researchId: pending.researchId,
      decisionId: pending.pending!.decisionId,
      expectedRevision: pending.revision,
      payload: { action: "approve" },
    },
  };
  return { port, decision };
}

function harness(): Harness {
  return {
    model: new PlanAndReportModel(),
    rounds: new BranchModelRounds(),
    registry: new ResearchRegistry(),
  };
}

function reloaded(state: ResearchState): MemoryResearchState {
  const stored = validateResearchSection(
    JSON.parse(JSON.stringify({ schema: 1, active: state, history: [] })),
  );
  const port = new MemoryResearchState();
  if (stored.ok) port.commits.push(stored.value.active!);
  return port;
}

function completeAnswer(events: readonly ResearchStreamEvent[]) {
  const last = events.at(-1);
  return last?.type === "complete" ? last.answer : null;
}

describe("deep research run", () => {
  it.each([
    { searchMode: "indexAndWeb" as const, told: "with search_index", not: "find_in_pages" },
    { searchMode: "indexOnly" as const, told: "with find_in_pages", not: "load_web_pages" },
  ])(
    "tells the branches of an $searchMode run with an indexed page store to search $told",
    async ({ searchMode, told, not }) => {
      const run = {
        ...harness(),
        searchMode,
        webSearch: true,
        webPages: fakeChatWebPages(),
      };
      const { port, decision } = await approvedResearch(run);

      await answer(run, { question: "Approve", researchState: port, research: decision });

      expect(branchRounds(run).tasks[0]).toContain(`search the pages ${told}`);
      expect(branchRounds(run).tasks[0]).not.toContain(not);
    },
  );

  it.each([
    { preset: "conservative" as const, pageToolSet: "basic" },
    { preset: "thorough" as const, pageToolSet: "full" },
  ])(
    "gives every branch of a $preset research, delegated ones included, the $pageToolSet page tools",
    async ({ preset, pageToolSet }) => {
      const run = { ...harness(), searchMode: "indexAndWeb" as const };
      const toolsetFactory = vi.fn(createResearchToolRegistry);
      let delegated: SubAgentExecutionPort | undefined;
      const service = deepResearchService(run.model, {
        retriever: retriever(),
        modelRound: run.rounds,
        searchProvider: new FakeSearchProvider(),
        webPages: fakeChatWebPages(),
        toolsetFactory,
      });
      const port = new MemoryResearchState();
      const turn = (question: string, research?: ResearchRequest["research"]) =>
        collectAsync(
          service.answer({
            question,
            mode: "deep-research",
            searchMode: run.searchMode,
            researchState: port,
            researchDepths: { chosen: () => preset, boundTo: () => preset, bind: () => {} },
            researchPlanModeOf: () => "auto",
            subAgentParent: {
              ...fakeParentRun().parent,
              bindExecution: (execution) => (delegated = execution),
            },
            finalizeAnswer: run.registry.finalizeAnswer,
            resolveEvidence: run.registry.resolveEvidence,
            ...(research ? { research } : {}),
          }),
        );
      await turn("Tides?");
      const pending = port.commits.at(-1)!;

      await turn("Approve", {
        type: "decision",
        decision: {
          researchId: pending.researchId,
          decisionId: pending.pending!.decisionId,
          expectedRevision: pending.revision,
          payload: { action: "approve" },
        },
      });
      const branchSets = toolsetFactory.mock.calls.map(([options]) => options.pageToolSet);
      await delegated!.run({
        sessionId: "child",
        runId: "run",
        attempt: 1,
        task: "Look it up",
        sourcePolicy: {
          searchMode: "webOnly",
          contextPaths: [],
          indexScope: "none",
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

      expect(branchSets.length).toBeGreaterThan(1);
      expect(new Set(branchSets)).toEqual(new Set([pageToolSet]));
      expect(toolsetFactory.mock.calls.at(-1)![0].pageToolSet).toBe(pageToolSet);
    },
  );

  it("runs approved branches in stage order and ends in a cited report", async () => {
    const run = harness();
    const drafted = JSON.parse(run.model.plan) as { branches: { buildsOn?: number[] }[] };
    drafted.branches[1]!.buildsOn = [1];
    run.model.plan = JSON.stringify(drafted);
    const { port, decision } = await approvedResearch(run);
    let commitsAtSynthesis = -1;
    run.model.onReport = () => {
      commitsAtSynthesis = port.commits.length;
    };
    const events = await answer(run, {
      question: "Approve",
      researchState: port,
      research: decision,
      includeContextDiagnostics: true,
    });

    const statuses = events.flatMap((event) => (event.type === "status" ? [event.message] : []));
    expect(statuses).toEqual([
      "Researching: Background",
      "Researching: Context",
      "Researching: Details",
      "Writing the research report…",
    ]);
    expect(port.commits.map((state) => state.phase)).not.toContain("discovering");
    expect(port.commits.at(-1)!.discovery).toBeNull();
    expect(branchRounds(run).tasks[2]).toContain(
      '<earlier branch="Background ">\n(unverified excerpt of its findings)\n' +
        "> The moon pulls the oceans and causes tides {{prior 1}}.",
    );
    const lastSettle = port.commits.findIndex(
      (state) =>
        state.executions.length > 0 &&
        state.executions.every((execution) => execution.state === "completed"),
    );
    expect(commitsAtSynthesis).toBeGreaterThan(lastSettle + 1);
    const final = port.commits.at(-1)!;
    expect(final.report).toMatchObject({
      quality: "complete",
      completedBranches: ["branch-1", "branch-3", "branch-2"],
      scale: { objectives: final.plan!.objectives.length },
      stats: {
        sourcesFound: 3,
        documentsOpened: 0,
        sourcesCited: 1,
        removedCitations: 1,
        uncitedBranches: [],
      },
    });
    const report = completeAnswer(events)!;
    expect(report.answer).toBe(final.report!.markdown);
    expect(report.answer).not.toContain("source-9:revision-9");
    const cited = /causes tides \[(\S+)\]/u.exec(report.answer)?.[1];
    expect(run.registry.resolveEvidence([cited!])).toHaveLength(1);
    expect(report.citations.map((citation) => citation.id)).toEqual([cited]);
    expect(run.model.requests.at(-1)!.maxTokens).toBe(MAX_REPORT_OUTPUT_TOKENS);
    expect(String(run.model.requests.at(-1)!.messages[0]!.content)).toContain("Current date:");
    expect(report.contextDiagnostics?.deepResearch?.tokensByStage).toContainEqual({
      stage: "writing",
      inputTokens: 40,
      outputTokens: 9,
      requests: 1,
      limitedRequests: 0,
      startedAt: fixedNow().toISOString(),
      endedAt: fixedNow().toISOString(),
    });
    expect(report.contextDiagnostics?.usage).toEqual({
      inputTokens: 40,
      outputTokens: 9,
      requests: 8,
      limitedRequests: 0,
    });
    expect(report.evidence?.map((chunk) => chunk.id)).toEqual([cited]);
    const diagnostics = report.contextDiagnostics!;
    expect(diagnostics.deepResearch?.quality).toEqual({
      report: {
        sourcesFound: 3,
        sourcesCited: 1,
        documentsOpened: 0,
        removedCitations: 1,
        uncitedBranches: [],
      },
      verification: null,
    });
    expect(diagnostics.answer?.citations).toMatchObject({
      occurrences: 1,
      sentenceCoverage: 50,
      verificationRan: false,
      uncitedPromptSourceIds: [],
      unknownCitationIds: [],
    });
    const codes = buildRunFlow(diagnostics).findings?.findings.map((finding) => finding.code);
    expect(codes).not.toContain("unknown-citations");
    const registered = registerConversationEvidence(
      createConversationSourceRegistry(),
      report.evidence ?? [],
      report.createdAt,
    );
    const bound = bindAnswerToConversationRegistry(
      report,
      registered.registry,
      registered.revisionIdByEvidenceId,
    );
    expect(bound.contextDiagnostics?.answer).toEqual(diagnostics.answer);
    expect(bound.contextDiagnostics?.answer?.citations.uncitedPromptSourceIds).toEqual([]);
    expect(
      buildRunFlow(bound.contextDiagnostics!).findings.findings.map((finding) => finding.code),
    ).toEqual([]);
  });

  it("preserves report blocks, their sources and galleries through chat persistence and commits the written report on a stop", async () => {
    const run = harness();
    branchRounds(run).closing = () => " The readings were 12.5 and 15.";
    const metrics = {
      type: "metrics",
      title: "Annual readings",
      items: [
        { label: "First", value: 12.5 },
        { label: "Second", value: 15 },
      ],
    };
    const stop = new AbortController();
    let stopDuringSearch = false;
    const search = vi.fn(async () => {
      if (stopDuringSearch) stop.abort();
      return [providerImage("tides", "Ocean tides")];
    });
    run.imageSearch = { enabledImageSources: () => [imageSearchSource(search)] };
    run.searchMode = "indexAndWeb";
    run.model.reportBody = [
      "## Answer",
      "",
      "The readings rose.",
      "",
      "```attest-block",
      JSON.stringify({ ...metrics, citationIds: ["s1"] }),
      "```",
      "```attest-images",
      '{"query":"ocean tides","title":"A tidal coast"}',
      "```",
    ].join("\n");
    const { port, decision } = await approvedResearch(run);

    const report = completeAnswer(
      await answer(run, {
        question: "Approve",
        researchState: port,
        research: decision,
      }),
    )!;
    expect(report.artifacts).toMatchObject([
      { ...metrics, id: "report-chart-1", citationIds: ["source-1:revision-1"] },
      {
        type: "image-gallery",
        id: "report-gallery-1",
        title: "A tidal coast",
        images: [{ sourceUrl: "https://photos.example.org/tides", licenceName: "CC BY" }],
      },
    ]);
    expect(report.answer).toBe(port.commits.at(-1)!.report!.markdown);
    expect(report.answer).not.toContain("```attest-block");
    expect(report.citations.map((citation) => citation.id)).toEqual(["source-1:revision-1"]);
    expect(report.evidence?.map((chunk) => chunk.id)).toEqual(["source-1:revision-1"]);
    expect(port.commits.at(-1)!.report!.stats?.sourcesCited).toBe(1);
    expect(report.answer).not.toContain("```attest-images");

    const fileSystem = new MemoryFileSystem();
    const repository = new FileChatRepository({ fileSystem, folder: "chats" });
    const saved = await repository.saveChat({
      messages: [
        { role: "assistant", content: report.answer, createdAt: report.createdAt, answer: report },
      ],
      lastAnswer: report,
      attachedContextPaths: [],
      chatSettings: { chatModelProfileId: "profile", searchMode: "indexOnly" },
    });
    const reloadedChat = await new FileChatRepository({ fileSystem, folder: "chats" }).loadChat(
      saved.id,
    );
    expect(reloadedChat?.messages.at(-1)?.answer?.artifacts).toEqual(report.artifacts);
    const note = formatResearchAnswerNote(reloadedChat!.messages.at(-1)!.answer!);
    expect(note).toContain("[Photo collection](https://photos.example.org/tides) | CC BY");

    const synthesizing = reloaded(port.commits.find((state) => state.phase === "synthesizing")!);
    const researchId = synthesizing.commits.at(-1)!.researchId;
    stopDuringSearch = true;
    const stopped = completeAnswer(
      await answer(run, {
        question: "Continue",
        researchState: synthesizing,
        research: { type: "continue", researchId },
        signal: stop.signal,
      }),
    )!;
    expect(search).toHaveBeenCalledTimes(2);
    expect(stopped.artifacts).toEqual([report.artifacts![0]]);
    expect(synthesizing.commits.at(-1)).toMatchObject({
      phase: "completed",
      report: { markdown: stopped.answer },
    });
  });

  it("does not send image queries when report image search is unavailable", async () => {
    const cases = ["index-only", "index-only branches", "web branch disabled", "no source enabled"];
    for (const unavailable of cases) {
      const run = harness();
      const search = vi.fn(async () => [providerImage("tides", "Ocean tides")]);
      run.imageSearch = {
        enabledImageSources: () =>
          unavailable === "no source enabled" ? [] : [imageSearchSource(search)],
      };
      run.searchMode = unavailable === "index-only" ? "indexOnly" : "indexAndWeb";
      if (unavailable === "index-only branches") {
        const plan = JSON.parse(run.model.plan) as { branches: { sourceScope?: string }[] };
        for (const branch of plan.branches) branch.sourceScope = "indexOnly";
        run.model.plan = JSON.stringify(plan);
      }
      run.model.reportSuffix = ["", "", "```attest-images", '{"query":"ocean tides"}', "```"].join(
        "\n",
      );
      const { port, decision } = await approvedResearch(run);
      if (unavailable === "web branch disabled") {
        const pending = port.commits.at(-1)!;
        const branches = pending.plan!.branches.map((branch, index) => ({
          ...branch,
          ...(index === pending.plan!.branches.length - 1
            ? { sourceScope: "webOnly" as const, enabled: false }
            : { sourceScope: "indexOnly" as const }),
        }));
        port.commits.push({ ...pending, plan: { ...pending.plan!, branches } });
      }
      const report = completeAnswer(
        await answer(run, {
          question: "Approve",
          researchState: port,
          research: decision,
        }),
      );

      expect(run.model.requests.at(-1)!.messages[0]!.content).not.toContain("attest-images");
      expect(report?.answer).not.toContain("attest-images");
      expect(report?.artifacts).toBeUndefined();
      expect(search).not.toHaveBeenCalled();
    }
  });

  it("continues a stopped research without rerunning completed branches and keeps it open when the summary is cut twice", async () => {
    const run = harness();
    const { port, decision } = await approvedResearch(run);
    const rounds = run.rounds as BranchModelRounds;
    rounds.hang.add("Collect details");
    const stop = new AbortController();
    rounds.onHang = () => stop.abort();
    await expect(
      answer(run, {
        question: "Approve",
        researchState: port,
        research: decision,
        signal: stop.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    const paused = port.commits.at(-1)!;
    expect(paused.executions.map((execution) => execution.state)).toEqual([
      "completed",
      "running",
      "pending",
    ]);

    rounds.hang.clear();
    rounds.tasks.length = 0;
    const [first, ...rest] = paused.executions;
    const tampered = {
      ...first!,
      finding: {
        ...first!.finding!,
        text: `${first!.finding!.text} Forged [source-7:revision-7].`,
        citationTokens: [...first!.finding!.citationTokens, "source-7:revision-7"],
      },
    };
    const resumed = reloaded({ ...paused, executions: [tampered, ...rest] });
    run.model.cutReport = true;
    const events = await answer(run, {
      question: "Continue",
      researchState: resumed,
      research: { type: "continue", researchId: paused.researchId },
    });

    expect(rounds.tasks.map((task) => task.includes("Collect background"))).not.toContain(true);
    const unwritten = resumed.commits.at(-1)!;
    const failure = "The output limit was reached after 4 words of reasoning, before the report.";
    expect(unwritten).toMatchObject({ phase: "synthesizing", reportFailure: failure });
    expect(unwritten.budget!.consumed.branchAttempts).toBe(4);
    expect(unwritten.budget!.consumed.modelRounds).toBeGreaterThanOrEqual(
      paused.budget!.consumed.modelRounds + 12,
    );
    const synthesizing = resumed.commits.find((state) => state.phase === "synthesizing")!;
    expect(unwritten.budget!.consumed.modelRounds).toBe(
      synthesizing.budget!.consumed.modelRounds + 2,
    );
    expect(
      run.model.requests
        .slice(-2)
        .map((request) => [
          request.messages[0]!.content.includes(CONCISE_REPORT_INSTRUCTION),
          request.reasoningEnabled,
        ]),
    ).toEqual([
      [false, undefined],
      [true, false],
    ]);
    const synthesis = String(run.model.requests.at(-1)?.messages.at(-1)?.content);
    expect(synthesis).toContain(first!.finding!.citationTokens[0]);
    expect(synthesis).not.toContain("source-7:revision-7");
    const offered = completeAnswer(events)!;
    expect(offered.answer).toContain(`The report was not written: ${failure}`);
    const [notice, ...materials] = offered.answer.split("\n\n> [!note]- ");
    expect(notice).toContain("You can write it again");
    expect(notice).not.toContain("causes tides");
    expect(materials).toHaveLength(3);
    const cited = /causes tides \[(\S+)\]/u.exec(offered.answer)?.[1];
    expect(run.registry.resolveEvidence([cited!])).toHaveLength(1);
    expect(offered.citations.map((citation) => citation.id)).toContain(cited);

    const withRoundsLeft = (rounds: number) =>
      reloaded({
        ...unwritten,
        budget: {
          ...unwritten.budget!,
          consumed: {
            ...unwritten.budget!.consumed,
            modelRounds: unwritten.plan!.limits.modelRoundsTotal - rounds,
          },
        },
      });
    const retry = { type: "continue" as const, researchId: paused.researchId };
    const oneLeft = withRoundsLeft(3);
    await answer(run, { question: "Again", researchState: oneLeft, research: retry });
    expect(oneLeft.commits.at(-1)).toMatchObject({ phase: "synthesizing" });
    const lastRound = withRoundsLeft(1);
    const short = completeAnswer(
      await answer(run, { question: "Again", researchState: lastRound, research: retry }),
    )!;
    expect(run.model.requests.at(-1)!.reasoningEnabled).toBe(false);
    expect(lastRound.commits.at(-1)).toMatchObject({
      phase: "completed",
      report: { quality: "partial", markdown: short.answer, summaryFailure: failure },
    });
    expect(short.answer).toContain("> [!note]- ");
    expect(short.answer).not.toContain("write it again");

    run.model.cutReport = false;
    run.searchMode = "webOnly";
    const gathering = reloaded({ ...unwritten, phase: "gathering" });
    await expect(
      answer(run, { question: "Again", researchState: gathering, research: retry }),
    ).rejects.toMatchObject({ details: { reason: "research-preflight" } });
    const rewritten = reloaded(unwritten);
    await answer(run, { question: "Again", researchState: rewritten, research: retry });
    expect(run.model.requests.at(-1)!.reasoningEnabled).toBe(false);
    expect(rewritten.commits.at(-1)).toMatchObject({
      phase: "completed",
      reportFailure: undefined,
      report: { quality: "complete" },
    });
    expect(rewritten.commits.at(-1)!.report!.summaryFailure).toBeUndefined();
  });

  it("writes a stopped research up from what it collected, running no branch and searching no image, in a chat without a readable source", async () => {
    const tracker = mcpHarness();
    const run = harness();
    const search = vi.fn(async () => [providerImage("tides", "Ocean tides")]);
    run.imageSearch = { enabledImageSources: () => [imageSearchSource(search)] };
    run.searchMode = "indexAndWeb";
    run.model.reportSuffix = ["", "", "```attest-images", '{"query":"ocean tides"}', "```"].join(
      "\n",
    );
    const { port, decision } = await approvedResearch(run);
    branchRounds(run).hang.add("Collect details");
    const stop = new AbortController();
    branchRounds(run).onHang = () => stop.abort();
    await expect(
      answer(run, {
        question: "Approve",
        researchState: port,
        research: decision,
        signal: stop.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    const paused = port.commits.at(-1)!;
    branchRounds(run).tasks.length = 0;
    run.searchMode = "webOnly";
    run.webSearch = false;
    const resumed = reloaded(paused);
    const events = await answer(run, {
      question: "Report",
      researchState: resumed,
      research: { type: "report", researchId: paused.researchId },
      mcp: tracker.mcp,
      includeContextDiagnostics: true,
    });

    expect(branchRounds(run).tasks).toEqual([]);
    expect(search).not.toHaveBeenCalled();
    expect(tracker.calls()).toEqual([]);
    expect(resumed.commits[1]).toMatchObject({ phase: "synthesizing" });
    expect(resumed.commits[1]!.executions.map((execution) => execution.state)).toEqual([
      "completed",
      "pending",
      "pending",
    ]);
    const stopUser = ENGLISH_RESEARCH_LABELS.stopUser;
    const final = resumed.commits.at(-1)!;
    expect(final.report).toMatchObject({
      quality: "partial",
      stopReason: stopUser,
      missingBranches: [
        { branchId: "branch-2", reason: stopUser },
        { branchId: "branch-3", reason: stopUser },
      ],
    });
    const report = completeAnswer(events)!;
    expect(report.answer).toContain("Part of the question is unanswered: Details");
    expect(report.answer).not.toContain(stopUser);
    const cited = /causes tides \[(\S+)\]/u.exec(report.answer)?.[1];
    expect(run.registry.resolveEvidence([cited!])).toHaveLength(1);
    expect(report.contextDiagnostics?.deepResearch?.turnKind).toBe("report");

    const testing = reloaded({
      ...paused,
      phase: "discovering",
      discovery: {
        hypotheses: [
          {
            hypothesisId: "h-1",
            revision: 1,
            previousRevision: null,
            branchId: "branch-1",
            claim: "The moon drives tides",
            alternative: "Wind drives tides",
            prediction: "A lunar cycle",
            disconfirmation: "No cycle",
            status: "untested",
            observationIds: [],
          },
        ],
        tests: [
          {
            testId: "test-1",
            hypothesisId: "h-1",
            hypothesisRevision: 1,
            kind: "literature-check",
            method: "Check tide tables",
            status: "proposed",
          },
        ],
        observations: [],
        cycles: [],
        notes: [],
        executions: [
          { ...paused.executions[1]!, workId: "test-1", branchId: "branch-1", attempts: 0 },
        ],
        omissions: [],
      },
    });
    await answer(run, {
      question: "Report",
      researchState: testing,
      research: { type: "report", researchId: paused.researchId },
    });
    expect(testing.commits[1]!.discovery!.executions.map((execution) => execution.state)).toEqual([
      "pending",
    ]);
    expect(testing.commits.at(-1)!.phase).toBe("completed");
  });

  it("ends the turn as failed when every branch fails all its attempts", async () => {
    const run = harness();
    const { port, decision } = await approvedResearch(run);
    branchRounds(run).runRound = () => Promise.reject(new Error("Model down"));
    const events = await answer(run, {
      question: "Approve",
      researchState: port,
      research: decision,
    });

    const final = port.commits.at(-1)!;
    expect(final.phase).toBe("failed");
    expect(completeAnswer(events)?.answer).toBe(`Research failed: ${final.terminalReason}`);
  });

  it("continues a research stored as closed for time far past the old limit and writes its report with the model", async () => {
    const run = harness();
    const { port, decision } = await approvedResearch(run);
    const pending = port.commits.at(-1)!;
    const activeMs = 10 * pending.plan!.limits.activeExecutionMs;
    const closed = { reason: "time" as const, dimension: null };
    port.commits.push({ ...pending, budget: { ...emptyBudgetState(), activeMs, closed } });
    let reported = false;
    run.model.onReport = () => {
      reported = true;
    };
    await answer(run, { question: "Approve", researchState: port, research: decision });

    const final = port.commits.at(-1)!;
    expect(reported).toBe(true);
    expect(final.budget!.closed).toBeNull();
    expect(final.report).toMatchObject({
      quality: "complete",
      missingBranches: [],
      stopReason: ENGLISH_RESEARCH_LABELS.stopSettled,
    });
  });

  it("offers the chat's MCP tools to main-path branches only after approval and labels their calls by server", async () => {
    const tracker = mcpHarness();
    const run = harness();
    run.rounds = scriptedModelRounds((request) =>
      request.messages.at(-1)?.role === "tool"
        ? {
            items: [{ type: "text", text: "Issue #7 is open." }],
            stopReason: "complete",
          }
        : callRound("mcp-1"),
    );
    const port = new MemoryResearchState();
    await answer(run, { question: "Tides?", researchState: port, mcp: tracker.mcp });
    expect(tracker.server.requests).toEqual([]);
    const pending = port.commits.at(-1)!;
    const events = await answer(run, {
      question: "Approve",
      researchState: port,
      mcp: tracker.mcp,
      includeContextDiagnostics: true,
      research: {
        type: "decision",
        decision: {
          researchId: pending.researchId,
          decisionId: pending.pending!.decisionId,
          expectedRevision: pending.revision,
          payload: { action: "approve" },
        },
      },
    });

    const offered = (run.rounds as ReturnType<typeof scriptedModelRounds>).requests.map(
      (request) => request.tools?.map((tool) => tool.function.name) ?? [],
    );
    expect(offered.every((names) => names.includes(TOOL))).toBe(true);
    const systems = (run.rounds as ReturnType<typeof scriptedModelRounds>).requests.map(
      (request) => request.messages[0]!.content,
    );
    expect(systems.every((text) => text.includes("### Трекер задач (tracker)\n"))).toBe(true);
    const works = port.commits.at(-1)!.executions.map((execution) => execution.workId);
    const starts = events.flatMap((event) => (event.type === "tool-call-start" ? [event] : []));
    expect(tracker.calls()).toHaveLength(starts.length);
    expect(starts.slice(0, works.length).map((event) => [event.id, event.label])).toEqual(
      works.map((workId) => [`${workId}:mcp-1`, "Трекер задач (tracker) › search_issues"]),
    );
    const modelTools = run.model.requests.flatMap((request) => request.tools ?? []);
    expect(
      modelTools.map((tool) => tool.function.name).filter((name) => name.startsWith("mcp_")),
    ).toEqual([]);
    const report = completeAnswer(events)!;
    expect(report.contextDiagnostics?.mcp?.calls).toEqual(
      starts.map(() => expect.objectContaining({ item: "search_issues", ok: true })),
    );
    const shared =
      JSON.stringify(buildRunFlow(report.contextDiagnostics!)) +
      diagnosticsHtml(report.contextDiagnostics!);
    expect(shared).not.toMatch(/PDF export issue|"query"|sk-live/u);
    expect(report.citations).toEqual([]);
    expect(
      run.model.requests.some((request) =>
        String(request.messages.at(-1)?.content).includes('sources="none"'),
      ),
    ).toBe(true);
    expect(report.answer).not.toContain("Issue #7");
    expect(JSON.stringify(port.commits.at(-1))).not.toMatch(/tracker|mcp/u);
  });

  it("cites the result of a search server from a main-path branch in the report as that server's source, read and not withheld", async () => {
    const tracker = mcpHarness({ role: "web-search", toolText: "Tides follow the moon." });
    const run = harness();
    branchRounds(run).tool = TOOL;
    const { port, decision } = await approvedResearch(run);

    const events = await answer(run, {
      question: "Approve",
      researchState: port,
      research: decision,
      mcp: tracker.mcp,
    });

    const final = port.commits.at(-1)!;
    const finding = final.executions[0]!.finding!;
    const [token] = finding.citationTokens;
    const cited = completeAnswer(events)!.evidence!.find(
      (chunk) => chunk.source.kind === "web" && chunk.source.mcp,
    );
    expect(final.executions.map((entry) => entry.path)).toEqual(["main", "main", "main"]);
    expect(run.registry.resolveEvidence([token!])[0]!.source).toMatchObject({
      mcp: { serverName: "Трекер задач (tracker)" },
    });
    expect(cited).toBeDefined();
    expect(finding.unreadCitedTokens ?? []).not.toContain(token);
    expect(final.report!.markdown).toContain(`[${token}]`);
    expect(final.report!.markdown).not.toContain("[source unavailable]");
    expect(tracker.mcp.fullResult("call-1")).toBeUndefined();
  });

  it("runs the research of a chat with no index and no built-in web on its MCP tools and stores only a built-in branch scope", async () => {
    const tracker = mcpHarness();
    const run = harness();
    run.noIndex = true;
    run.searchMode = "none";
    run.webSearch = false;
    const search = vi.fn(async () => [providerImage("tides", "Ocean tides")]);
    run.imageSearch = { enabledImageSources: () => [imageSearchSource(search)] };
    run.model.reportSuffix = ["", "", "```attest-images", '{"query":"ocean tides"}', "```"].join(
      "\n",
    );
    run.rounds = scriptedModelRounds((request) =>
      request.messages.at(-1)?.role === "tool"
        ? { items: [{ type: "text", text: "Issue #7 is open." }], stopReason: "complete" }
        : callRound("mcp-1"),
    );
    const port = new MemoryResearchState();
    await answer(run, { question: "Tides?", researchState: port, mcp: tracker.mcp });
    const pending = port.commits.at(-1)!;
    const approve = {
      question: "Approve",
      researchState: port,
      research: {
        type: "decision" as const,
        decision: {
          researchId: pending.researchId,
          decisionId: pending.pending!.decisionId,
          expectedRevision: pending.revision,
          payload: { action: "approve" },
        },
      },
    };
    const resume = {
      question: "Continue",
      researchState: port,
      research: { type: "continue" as const, researchId: pending.researchId },
    };
    const preflight = { details: { reason: "research-preflight" } };
    await expect(answer(run, approve)).rejects.toMatchObject(preflight);
    await expect(answer(run, resume)).rejects.toMatchObject(preflight);
    expect(tracker.calls()).toEqual([]);
    await answer(run, { ...resume, mcp: tracker.mcp });

    const final = port.commits.at(-1)!;
    expect(final.phase).toBe("completed");
    expect(new Set(final.plan!.branches.map((branch) => branch.sourceScope))).toEqual(
      new Set(["indexAndWeb"]),
    );
    expect(tracker.calls().length).toBeGreaterThan(0);
    expect(search).not.toHaveBeenCalled();
    expect(JSON.stringify(port.commits)).not.toContain("mcpOnly");
  });

  it("continues an approved plan whose index is gone: an index-only branch runs on the MCP tools alone, or fails without them", async () => {
    const tracker = mcpHarness();
    const run = harness();
    run.webSearch = true;
    run.searchMode = "indexAndWeb";
    const plan = JSON.parse(planReply(3)) as { branches: Record<string, unknown>[] };
    plan.branches[0]!.sourceScope = "indexOnly";
    run.model.plan = JSON.stringify(plan);
    const rounds = scriptedModelRounds((request) =>
      request.tools?.some((tool) => tool.function.name === TOOL) &&
      request.messages.at(-1)?.role !== "tool"
        ? callRound("mcp-1")
        : { items: [{ type: "text", text: "Done." }], stopReason: "complete" },
    );
    run.rounds = rounds;
    const { port, decision } = await approvedResearch(run);
    run.noIndex = true;
    const without = reloaded(port.commits.at(-1)!);
    await answer(run, { question: "Approve", researchState: without, research: decision });
    expect(without.commits.at(-1)!.executions[0]).toMatchObject({
      state: "failed",
      terminalReason: ENGLISH_RESEARCH_LABELS.branchUnavailable,
    });
    expect(tracker.calls()).toEqual([]);

    await answer(run, {
      question: "Approve",
      researchState: port,
      research: decision,
      mcp: tracker.mcp,
    });

    expect(port.commits.at(-1)!.phase).toBe("completed");
    const offered = (task: string) =>
      rounds.requests
        .filter((request) =>
          request.messages.some((message) => String(message.content).includes(task)),
        )
        .flatMap((request) => request.tools?.map((tool) => tool.function.name) ?? []);
    expect(offered("Collect background")).toContain(TOOL);
    expect(offered("Collect background")).not.toContain("search_web");
    expect(offered("Collect context")).toContain("search_web");
    expect(offered("Collect context")).not.toContain("search_index");
    expect(tracker.calls().length).toBeGreaterThanOrEqual(3);
  });

  it("declines a pending MCP approval and keeps queued MCP calls off the server when the run is stopped", async () => {
    const tracker = mcpHarness({ approval: "ask" });
    const run = harness();
    run.parallelCalls = true;
    run.rounds = scriptedModelRounds(() => ({
      items: ["mcp-1", "mcp-2"].map((id) => ({
        type: "toolCall" as const,
        call: { id, name: TOOL, arguments: { query: "pdf" } },
      })),
      stopReason: "tool_calls",
    }));
    const { port, decision } = await approvedResearch(run);
    const stop = new AbortController();
    const unsubscribe = tracker.approvals.subscribe(() => {
      if (tracker.approvals.pending("chat-1").length > 0) stop.abort();
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(
        answer(run, {
          question: "Approve",
          researchState: port,
          research: decision,
          mcp: tracker.mcp,
          signal: stop.signal,
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      await settle();
    } finally {
      unsubscribe();
      process.off("unhandledRejection", onUnhandled);
    }

    expect(stop.signal.aborted).toBe(true);
    expect(tracker.approvals.pending("chat-1")).toEqual([]);
    expect(tracker.calls()).toEqual([]);
    expect(tracker.mcp.diagnostics().calls).toEqual([]);
    expect(unhandled).toEqual([]);
    expect(port.commits.at(-1)!.executions.map((execution) => execution.state)).toEqual([
      "running",
      "pending",
      "pending",
    ]);
  });
});
