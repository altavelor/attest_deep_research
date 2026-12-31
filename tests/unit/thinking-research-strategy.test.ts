import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { longestRun, withLongPage } from "../support/longPage";
import { ThinkingResearchStrategy } from "@application/use-cases/research/strategies/ThinkingResearchStrategy";
import type {
  ResearchExecutionContext,
  ResearchStrategyDeps,
  ResearchStrategyOutcome,
} from "@application/use-cases/research/strategies/ResearchStrategy";
import type { ResearchStreamEvent } from "@application/contracts/research";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import type {
  ModelRoundProvider,
  ModelRoundRequest,
  ModelRoundResult,
  ToolCallingCapabilities,
} from "@core/agent";
import type { ResearchExecutionPolicy } from "@core/research";
import { researchModeRetrievalParameters } from "@core/research";
import { NO_PICTURES_IN_VIEW } from "@application/use-cases/research/strategies/thinkingImages";
import { fakePictureServices } from "../support/pictureServices";
import {
  loadUserImages,
  registerAttachedImages,
} from "@application/use-cases/research/strategies/attachedImages";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { FileChatImageStore } from "@adapters/filesystem/FileChatImageStore";
import { pngBytes } from "../support/imageBytes";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { forcedAnswerEvidenceMessage } from "@application/use-cases/research/forcedAnswerSynthesis";
import { citation, fixedNow, markdownSource, retrieved, webSource } from "../support/factories";
import { fakeParentRun, recordingDelegator } from "../support/subAgentSessions";
import type { SearchProvider } from "@application/ports";
import { scopeSearchProvider, WebRequestLedger } from "@application/web";
import { MAX_EXPORTED_WEB } from "@application/sources";
import type { ResearchAnswer } from "@core/answer";
import type { SubAgentDelegator } from "@application/ports/subAgent";
import type { ContextDiagnostics } from "@core/diagnostics";
import { MAX_PROMPT_SYSTEM_CHARS } from "@core/diagnosticsPromptTypes";
import { findWebSourceDescriptor, WIKIMEDIA_COMMONS_SOURCE_ID } from "@core/web";

const CAPABILITIES: ToolCallingCapabilities = {
  calls: true,
  choiceRequired: true,
  choiceSpecific: true,
  parallelCalls: true,
};

const POLICY: ResearchExecutionPolicy = {
  strategy: "thinking",
  reason: "thinking-eligible",
  requiredTools: [],
  bootstrapChoice: { type: "auto" },
  parallelToolCalls: true,
  supportsSpecificChoice: true,
};

function emptyRetriever() {
  return { search: async () => ({ chunks: [], citations: [], usedFallback: false }) };
}

function scriptedRounds(
  handler: (request: ModelRoundRequest, index: number) => ModelRoundResult,
): ModelRoundProvider & { requests: ModelRoundRequest[] } {
  const requests: ModelRoundRequest[] = [];
  return {
    requests,
    async listModels() {
      return ["m"];
    },
    async runRound(request: ModelRoundRequest) {
      requests.push(request);
      return handler(request, requests.length);
    },
  };
}

function strategy(
  modelRound: ModelRoundProvider,
  searchProvider?: SearchProvider,
  overrides: Partial<ResearchStrategyDeps> = {},
): ThinkingResearchStrategy {
  const deps = {
    ...(searchProvider ? { searchProvider } : {}),
    chatModelName: "m",
    chatOptions: {},
    modelRound,
    modelRoundFactory: () => modelRound,
    retriever: emptyRetriever(),
    evidenceLimit: 5,
    toolsetFactory: createResearchToolRegistry,
    toolsEnabled: true,
    toolCapabilities: CAPABILITIES,
    now: fixedNow,
    ...overrides,
  } as unknown as ResearchStrategyDeps;
  return new ThinkingResearchStrategy(deps);
}

function context(
  overrides: Partial<ResearchExecutionContext["request"]> = {},
): ResearchExecutionContext {
  const searchMode = overrides.searchMode ?? "indexOnly";
  const question = overrides.question ?? "What is X?";
  return {
    request: {
      question,
      mode: "thinking",
      searchMode,
      includeContextDiagnostics: true,
      ...overrides,
    },
    question,
    searchMode,
    retrieval: researchModeRetrievalParameters("thinking"),
    policy: POLICY,
  };
}

async function drain(
  generator: AsyncGenerator<ResearchStreamEvent, ResearchStrategyOutcome>,
): Promise<{ events: ResearchStreamEvent[]; outcome: ResearchStrategyOutcome }> {
  const events: ResearchStreamEvent[] = [];
  let next = await generator.next();
  while (!next.done) {
    events.push(next.value);
    next = await generator.next();
  }
  return { events, outcome: next.value };
}

it("adds user instructions to the Thinking system message", async () => {
  const modelRound = scriptedRounds(() => ({
    items: [{ type: "text", text: "Answer." }],
    stopReason: "complete",
  }));
  const additions = "Use metric units.\nList open questions.";
  await drain(
    strategy(modelRound, undefined, { systemPromptAdditions: additions }).execute(context()),
  );

  const system = modelRound.requests[0]!.messages[0]!;
  expect(system.role).toBe("system");
  expect(system.content).toContain("You are Attest");
  expect(system.content).toContain(`\n\n${additions}`);
});

describe("ThinkingResearchStrategy chat web pages", () => {
  it.each([
    { thinkingLevel: "balanced" as const, pageToolSet: "basic", walks: false },
    { thinkingLevel: "thorough" as const, pageToolSet: "full", walks: true },
  ])(
    "gives the linked chat store and the $pageToolSet page tools to a $thinkingLevel Thinking run",
    async ({ thinkingLevel, pageToolSet, walks }) => {
      const webPages = fakeChatWebPages();
      const toolsetFactory = vi.fn(createResearchToolRegistry);
      const modelRound = scriptedRounds(() => ({
        items: [{ type: "text" as const, text: "Answer." }],
        stopReason: "complete" as const,
      }));

      await drain(
        strategy(modelRound, { search: async () => [] }, { toolsetFactory, webPages }).execute(
          context({
            searchMode: "webOnly",
            thinkingLevel,
            chatHistory: [{ role: "user", content: "The question before" }],
          }),
        ),
      );

      expect(toolsetFactory.mock.calls[0]![0]).toMatchObject({
        webPages,
        pageToolSet,
        pageQuestion: expect.stringMatching(/^The question before\n\n.+/),
      });
      const system = String(modelRound.requests[0]!.messages[0]!.content);
      expect(system).toContain(
        "Vault index is OFF: search_index and the other index tools cover only the web pages loaded",
      );
      expect(system.includes("Walk the sections of a page")).toBe(walks);
    },
  );
});

describe("ThinkingResearchStrategy clean answer excerpts", () => {
  it("excerpts a long page to 16,000 characters in a direct run and 32,000 with full page tools", async () => {
    const lengths: number[] = [];
    for (const direct of [true, false]) {
      const webPages = { ...fakeChatWebPages(), direct };
      const modelRound = scriptedRounds((request) => ({
        items: request.tools?.length === 0 ? [{ type: "text" as const, text: "Answer." }] : [],
        stopReason: "complete" as const,
      }));

      await drain(
        strategy(
          modelRound,
          { search: async () => [] },
          {
            toolsetFactory: withLongPage(createResearchToolRegistry),
            webPages,
          },
        ).execute(context({ searchMode: "webOnly", thinkingLevel: "thorough" })),
      );

      lengths.push(longestRun(modelRound.requests.at(-1)!.messages.at(-1)!.content));
    }

    expect(lengths).toEqual([16_000, 32_000]);
  });
});

describe("ThinkingResearchStrategy failure paths", () => {
  it("returns a cancelled outcome and no answer when the run is aborted mid-stream", async () => {
    const controller = new AbortController();
    const modelRound = scriptedRounds((request, index) => {
      if (index === 1) {
        request.onDelta?.({ type: "text", text: "partial answer" });
        controller.abort();
        return {
          items: [
            {
              type: "toolCall" as const,
              call: { id: "1", name: "search_index", arguments: { query: "x" } },
            },
          ],
          stopReason: "tool_calls" as const,
        };
      }
      return { items: [{ type: "text" as const, text: "late" }], stopReason: "complete" as const };
    });

    const { events, outcome } = await drain(
      strategy(modelRound).execute(context({ signal: controller.signal })),
    );

    expect(outcome).toEqual({ kind: "cancelled" });
    expect(events.some((event) => event.type === "complete")).toBe(false);
    expect(events).toContainEqual({
      type: "checkpoint-delta",
      checkpointId: "round-1",
      round: 1,
      content: "partial answer",
    });
    expect(modelRound.requests).toHaveLength(1);
  });

  it("returns a failed outcome with an empty answer when answer synthesis fails", async () => {
    const modelRound = scriptedRounds((_request, index) =>
      index === 1
        ? {
            items: [
              {
                type: "toolCall" as const,
                call: { id: "1", name: "search_index", arguments: { query: "x" } },
              },
            ],
            stopReason: "tool_calls" as const,
          }
        : { items: [], stopReason: "error" as const },
    );

    const { events, outcome } = await drain(strategy(modelRound).execute(context()));

    expect(modelRound.requests).toHaveLength(2);
    expect(events.find((event) => event.type === "tool-call-end")).toMatchObject({ ok: true });
    expect(events.some((event) => event.type === "checkpoint-complete")).toBe(false);
    expect(outcome).toMatchObject({
      kind: "failed",
      failure: { ok: false, reason: "provider-error" },
      answer: { answer: "", citations: [], evidence: [] },
    });
    expect(events.some((event) => event.type === "complete")).toBe(false);
    if (outcome.kind !== "failed") return;
    expect(outcome.diagnostics).toMatchObject({
      executionStrategy: "instant-fallback",
      answer: { citations: { verificationRan: false } },
      thinking: { fallbackReason: "provider-error" },
    });
  });

  it("answers in the last round of its work level when the model keeps calling tools", async () => {
    let searches = 0;
    const retriever = {
      search: async () => {
        searches += 1;
        const source = {
          id: `c${searches}`,
          kind: "web" as const,
          title: `Page ${searches}`,
          url: `https://example.com/${searches}`,
          snippet: "",
          retrievedAt: "2026-01-01T00:00:00.000Z",
          wasContentFetched: true,
        };
        const chunk = {
          id: source.id,
          text: `Fact ${searches}.`,
          score: 1,
          contentHash: source.id,
          source,
        };
        return {
          chunks: [chunk],
          citations: [{ id: source.id, source, label: source.title }],
          usedFallback: false,
        };
      },
    };
    const levels: [level: "conservative" | undefined, rounds: number][] = [
      [undefined, 30],
      ["conservative", 12],
    ];
    for (const [thinkingLevel, rounds] of levels) {
      const modelRound = scriptedRounds((request, index) =>
        request.toolChoice?.type === "none"
          ? {
              items: [{ type: "text" as const, text: "Final answer." }],
              stopReason: "complete" as const,
            }
          : {
              items: [
                {
                  type: "toolCall" as const,
                  call: { id: `${index}`, name: "search_index", arguments: { query: `q${index}` } },
                },
              ],
              stopReason: "tool_calls" as const,
            },
      );

      const { events, outcome } = await drain(
        strategy(modelRound, undefined, { retriever }).execute(
          context(thinkingLevel ? { thinkingLevel } : {}),
        ),
      );

      expect(outcome).toEqual({ kind: "completed" });
      expect(modelRound.requests).toHaveLength(rounds);
      expect(modelRound.requests[rounds - 2].toolChoice).toEqual({ type: "auto" });
      expect(modelRound.requests[rounds - 1].toolChoice).toEqual({ type: "none" });
      expect(events.find((event) => event.type === "complete")).toMatchObject({
        answer: {
          answer: "Final answer.",
          contextDiagnostics: { thinking: { budgets: { maxRounds: rounds } } },
        },
      });
    }
  });

  it("falls back without calling the model when the thinking prompt exceeds the context limit", async () => {
    const modelRound = scriptedRounds(() => ({
      items: [{ type: "text" as const, text: "must not run" }],
      stopReason: "complete" as const,
    }));

    const { events, outcome } = await drain(
      strategy(modelRound, undefined, { contextLimitTokens: 1 }).execute(context()),
    );

    expect(modelRound.requests).toHaveLength(0);
    expect(events.some((event) => event.type === "complete")).toBe(false);
    expect(outcome).toMatchObject({
      kind: "failed",
      failure: { ok: false, reason: "context-limit-exceeded" },
      diagnostics: {
        executionStrategy: "instant-fallback",
        thinking: { fallbackReason: "context-limit-exceeded" },
      },
    });
  });

  it("completes with an empty citation set when retrieval returns nothing", async () => {
    const modelRound = scriptedRounds((_request, index) =>
      index === 1
        ? {
            items: [
              {
                type: "toolCall" as const,
                call: { id: "1", name: "search_index", arguments: { query: "x" } },
              },
            ],
            stopReason: "tool_calls" as const,
          }
        : {
            items: [{ type: "text" as const, text: "No sources found." }],
            stopReason: "complete" as const,
          },
    );

    const { events, outcome } = await drain(strategy(modelRound).execute(context()));

    expect(outcome).toEqual({ kind: "completed" });
    const complete = events.find((event) => event.type === "complete");
    expect(complete).toMatchObject({
      answer: { answer: "No sources found.", citations: [], evidence: [] },
    });
    expect(events.find((event) => event.type === "tool-call-end")).toMatchObject({ ok: true });
  });

  it("stores the marks of the system prompt with the attempt and none at or beyond the stored text", async () => {
    const answers = scriptedRounds(() => ({
      items: [{ type: "text" as const, text: "Done." }],
      stopReason: "complete" as const,
    }));
    const withRegistry = (descriptionChars: number) => ({
      indexDescription: { text: "d".repeat(descriptionChars), diagnostics: {} },
      request: {
        ...context().request,
        conversationRegistry: {
          catalog: [
            { sourceId: "s", title: "T", kind: "markdown", canonicalKey: "k", revisions: [] },
          ],
          catalogText: "catalog",
          relevantEvidence: [],
        },
      },
    });
    const complete = async (extra: object) => {
      const { events } = await drain(strategy(answers).execute({ ...context(), ...extra }));
      const done = events.find((event) => event.type === "complete");
      if (done?.type !== "complete") throw new Error("no completion");
      return done.answer.contextDiagnostics?.thinking?.promptSections;
    };
    const registryStart = async (descriptionChars: number) => {
      answers.requests.length = 0;
      await complete(withRegistry(descriptionChars));
      return answers.requests[0].messages[0].content!.indexOf("Conversation source registry.");
    };

    const plain = await complete({});
    expect(plain?.[0]).toEqual({ id: "identity", start: 0 });

    const probe = 40_000;
    const atCap = probe + MAX_PROMPT_SYSTEM_CHARS - (await registryStart(probe));
    expect(await registryStart(atCap)).toBe(MAX_PROMPT_SYSTEM_CHARS);
    const beforeCap = await complete(withRegistry(atCap - 1));
    const atCapMarks = await complete(withRegistry(atCap));
    expect(beforeCap?.at(-1)).toEqual({
      id: "conversation-registry",
      start: MAX_PROMPT_SYSTEM_CHARS - 1,
    });
    expect(atCapMarks?.map((mark) => mark.id)).toContain("index-description");
    expect(atCapMarks?.map((mark) => mark.id)).not.toContain("conversation-registry");
  });

  it("words the notice for a leaked answer in the user's language", async () => {
    const modelRound = scriptedRounds(() => ({
      items: [{ type: "text" as const, text: "<tool_run_subagent>x</tool_run_subagent>" }],
      stopReason: "complete" as const,
    }));
    const translate = (key: string) => `translated ${key}`;

    const { events } = await drain(
      strategy(modelRound, undefined, { translate }).execute(context()),
    );

    expect(events.find((event) => event.type === "complete")).toMatchObject({
      answer: { answer: "translated chat.answer.empty" },
    });
  });

  it("records unknown citation ids in diagnostics without presenting them as verified evidence", async () => {
    const modelRound = scriptedRounds(() => ({
      items: [
        {
          type: "text" as const,
          text: "The source says this [missing-source].\n\n| A | B | Notes |\n| - | - | - |\n| 1 | [missing-source] | |",
        },
      ],
      stopReason: "complete" as const,
    }));

    const { events, outcome } = await drain(strategy(modelRound).execute(context()));

    expect(outcome).toEqual({ kind: "completed" });
    expect(events.find((event) => event.type === "complete")).toMatchObject({
      answer: {
        answer: "The source says this.\n\n| A | Notes |\n| - | - |\n| 1 |  |",
        citations: [],
        contextDiagnostics: {
          thinking: { unknownCitationIds: ["missing-source"] },
          answer: {
            citations: {
              verificationRan: true,
              unknownCitationIds: ["missing-source"],
            },
          },
        },
      },
    });
  });

  it("adds active-note evidence before the model runs and exposes a cited note in the answer", async () => {
    const modelRound = scriptedRounds(() => ({
      items: [
        {
          type: "text" as const,
          text: "The active note is relevant [active-1] [active-1].",
        },
      ],
      stopReason: "complete" as const,
    }));
    const noteTools = {
      execute: vi.fn(async () => ({
        ok: true,
        result: JSON.stringify({
          chunks: [
            {
              id: "active-1",
              text: "A relevant note.",
              evidenceSource: {
                id: "active-source",
                kind: "markdown",
                title: "Active note",
                path: "Notes/Active.md",
                headingPath: [],
              },
            },
          ],
        }),
      })),
      mutationEnabled: () => false,
      setCitationProvider: vi.fn(),
    };

    const { events, outcome } = await drain(
      strategy(modelRound, undefined, { noteTools: noteTools as never }).execute(
        context({ includeActiveFile: true, activeFilePath: "Notes/Active.md" }),
      ),
    );

    expect(noteTools.execute).toHaveBeenCalledWith({
      id: "active-note-prefetch",
      name: "get_active_note",
      arguments: {},
    });
    expect(outcome).toEqual({ kind: "completed" });
    expect(events.find((event) => event.type === "complete")).toMatchObject({
      answer: {
        answer: "The active note is relevant [active-1].",
        evidence: [{ id: "active-1" }],
        citations: [{ id: "active-1" }],
        contextDiagnostics: {
          answer: {
            citations: {
              occurrences: 1,
              uniqueLabels: 1,
              byLabel: { "active-1": 1 },
              uncitedPromptSourceIds: [],
              collapsedOccurrences: 1,
              verificationRan: true,
            },
          },
        },
      },
    });
  });
});

describe("ThinkingResearchStrategy citation normalization", () => {
  const webSource = {
    id: "c1",
    kind: "web" as const,
    title: "Pricing",
    url: "https://openai.com/pricing",
    snippet: "",
    retrievedAt: "2026-01-01T00:00:00.000Z",
    wasContentFetched: true,
  };

  function webRetriever() {
    const chunk = {
      id: "c1",
      text: "GPT-4o costs $2.50 per 1M input tokens.",
      score: 1,
      contentHash: "c1",
      source: webSource,
    };
    return {
      search: async () => ({
        chunks: [chunk],
        citations: [{ id: "c1", source: webSource }],
        usedFallback: false,
      }),
    };
  }

  function answering(text: string): ModelRoundProvider & { requests: ModelRoundRequest[] } {
    return scriptedRounds((_request, index) =>
      index === 1
        ? {
            items: [
              {
                type: "toolCall" as const,
                call: { id: "1", name: "search_index", arguments: { query: "x" } },
              },
            ],
            stopReason: "tool_calls" as const,
          }
        : { items: [{ type: "text" as const, text }], stopReason: "complete" as const },
    );
  }

  function strategyWithWebEvidence(modelRound: ModelRoundProvider): ThinkingResearchStrategy {
    const deps = {
      chatModelName: "m",
      chatOptions: {},
      modelRound,
      modelRoundFactory: () => modelRound,
      retriever: webRetriever(),
      evidenceLimit: 5,
      toolsetFactory: createResearchToolRegistry,
      toolsEnabled: true,
      toolCapabilities: CAPABILITIES,
      now: fixedNow,
    } as unknown as ResearchStrategyDeps;
    return new ThinkingResearchStrategy(deps);
  }

  it("resolves a url handle to its evidence id and cites it", async () => {
    const modelRound = answering("GPT-4o costs $2.50 [url:https://openai.com/pricing].");

    const { events } = await drain(strategyWithWebEvidence(modelRound).execute(context()));

    const complete = events.find((event) => event.type === "complete");
    expect(complete).toMatchObject({
      answer: {
        answer: "GPT-4o costs $2.50 [c1].",
        citations: [{ id: "c1" }],
      },
    });
    expect((complete as { answer: { webReferences?: unknown } }).answer.webReferences).toBe(
      undefined,
    );
  });

  it("removes a cited page when its content was not registered as evidence", async () => {
    const modelRound = answering(
      "Costs $2.50 [url:https://openai.com/pricing] but see [url:https://example.com/unseen].",
    );

    const { events } = await drain(strategyWithWebEvidence(modelRound).execute(context()));

    const complete = events.find((event) => event.type === "complete");
    expect(complete).toMatchObject({
      answer: {
        answer: "Costs $2.50 [c1] but see.",
        citations: [{ id: "c1" }],
      },
    });
    if (complete?.type !== "complete") throw new Error("no completion");
    expect(complete.answer.evidence?.map((chunk) => chunk.id)).toEqual(["c1"]);
    expect(complete.answer.citations.map((citation) => citation.id)).toEqual(["c1"]);
    expect(complete.answer.contextDiagnostics?.thinking?.unknownCitationIds).toEqual([
      "url:https://example.com/unseen",
    ]);
    expect(complete.answer.contextDiagnostics?.answer?.citations.unknownCitationIds).toEqual([
      "url:https://example.com/unseen",
    ]);
  });
});

describe("ThinkingResearchStrategy sub-agent telemetry", () => {
  function callingSubAgent(): ModelRoundProvider & { requests: ModelRoundRequest[] } {
    return scriptedRounds((_request, index) =>
      index === 1
        ? {
            items: [
              {
                type: "toolCall" as const,
                call: {
                  id: "sub-1",
                  name: "run_subagent",
                  arguments: { task: "check X", maxSearches: 2 },
                },
              },
            ],
            stopReason: "tool_calls" as const,
          }
        : { items: [{ type: "text" as const, text: "done" }], stopReason: "complete" as const },
    );
  }

  async function runWithSubAgent(
    delegator: SubAgentDelegator,
  ): Promise<ContextDiagnostics | undefined> {
    const { events } = await drain(
      strategy(callingSubAgent()).execute(
        context({ subAgentDelegator: delegator, subAgentParent: fakeParentRun().parent }),
      ),
    );
    const complete = events.find((event) => event.type === "complete");
    if (complete?.type !== "complete") throw new Error("no completion");
    return complete.answer.contextDiagnostics;
  }

  it("counts each accepted child run once in the thinking diagnostics", async () => {
    const diagnostics = await runWithSubAgent(recordingDelegator().delegator);

    expect(diagnostics?.thinking?.subAgents).toMatchObject({
      count: 1,
      topLevelSearchCalls: 0,
      importedSources: 0,
      droppedSources: 0,
    });
    expect(diagnostics?.thinking?.mapSources).toBeUndefined();
  });

  it("shows the chat's sub-agent sessions to the parent model", async () => {
    const rounds = callingSubAgent();
    const { parent } = fakeParentRun();
    parent.listSessions = async () => [
      { sessionId: "s-1", title: "Task", state: "finished", lastRunId: "r-1", attempt: 1 },
    ];

    await drain(
      strategy(rounds).execute(
        context({ subAgentDelegator: recordingDelegator().delegator, subAgentParent: parent }),
      ),
    );

    expect(JSON.stringify(rounds.requests[0]?.messages)).toContain("- s-1 · Task · finished");
    let listed = 0;
    parent.listSessions = async () => {
      listed += 1;
      return [];
    };
    await drain(strategy(callingSubAgent()).execute(context({ subAgentParent: parent })));
    expect(listed).toBe(0);
  });

  it("records no summary when the delegator refused the command", async () => {
    const { delegator } = recordingDelegator();
    delegator.create = async () => {
      throw new Error("refused");
    };

    const diagnostics = await runWithSubAgent(delegator);

    expect(diagnostics?.thinking?.subAgents).toBeUndefined();
  });
});

describe("ThinkingResearchStrategy evidence export", () => {
  const queries = ["first", "second", "third", "fourth"];
  const hitUrl = (query: string, index: number) => `https://example.com/${query}/${index + 1}`;
  const searchProvider: SearchProvider = {
    search: async (query) =>
      Array.from({ length: 15 }, (_, index) => ({
        source: webSource(hitUrl(query, index)),
        rank: index + 1,
        query,
      })),
    fetchPage: async (url) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: `Page ${url}`,
      contentType: "text/html",
      bytes: 10,
      truncated: false,
      redirects: [],
    }),
  };

  async function exportedAnswer(
    finalRound: ModelRoundResult,
    presented: ModelRoundResult[] = [],
  ): Promise<ResearchAnswer> {
    const opened = [hitUrl("first", 0), hitUrl("first", 1)];
    const modelRound = scriptedRounds((_request, index) => {
      if (index === 1) {
        return {
          items: [
            {
              type: "toolCall" as const,
              call: { id: "list", name: "search_web", arguments: { queries, limit: 15 } },
            },
          ],
          stopReason: "tool_calls" as const,
        };
      }
      if (index === 2) {
        return {
          items: opened.map((url, position) => ({
            type: "toolCall" as const,
            call: { id: `open-${position}`, name: "fetch_url", arguments: { url } },
          })),
          stopReason: "tool_calls" as const,
        };
      }
      return presented[index - 3] ?? finalRound;
    });
    const { events, outcome } = await drain(
      strategy(modelRound, searchProvider).execute(context({ searchMode: "webOnly" })),
    );
    const answer =
      outcome.kind === "failed"
        ? outcome.answer
        : (events.find((event) => event.type === "complete") as { answer: ResearchAnswer }).answer;
    return answer!;
  }

  const webUrls = ({ evidence = [] }: ResearchAnswer) =>
    evidence.flatMap(({ source }) => (source.kind === "web" ? [source.url] : []));

  it("persists opened and cited hits plus unread hits up to the export limit, not every hit listed", async () => {
    const cited = hitUrl("fourth", 14);
    const completed = webUrls(
      await exportedAnswer({
        items: [{ type: "text" as const, text: `Answer [url:${cited}]` }],
        stopReason: "complete" as const,
      }),
    );
    expect(completed).toHaveLength(MAX_EXPORTED_WEB);
    expect(completed).toEqual(
      expect.arrayContaining([hitUrl("first", 0), hitUrl("first", 1), cited]),
    );
    expect(completed).not.toContain(hitUrl("fourth", 13));

    const failed = webUrls(await exportedAnswer({ items: [], stopReason: "error" as const }));
    expect(failed).toHaveLength(MAX_EXPORTED_WEB);
    expect(failed).toEqual(expect.arrayContaining([hitUrl("first", 0), hitUrl("first", 1)]));
    expect(failed).not.toContain(cited);
  });

  it("keeps the evidence only a block cites and names it by its id", async () => {
    const cited = hitUrl("fourth", 14);
    const block = {
      type: "metrics",
      title: "Rate",
      items: [{ label: "Now", value: 1 }],
      citationIds: [`url:${cited}`],
    };
    const answer = await exportedAnswer(
      {
        items: [
          {
            type: "text" as const,
            text: `Answer.\n\n\`\`\`attest-block\n${JSON.stringify(block)}\n\`\`\``,
          },
        ],
        stopReason: "complete" as const,
      },
      [],
    );

    const source = answer.evidence!.find(
      ({ source }) => source.kind === "web" && source.url === cited,
    );
    expect(source).toBeDefined();
    expect(answer.artifacts).toMatchObject([
      { id: "report-chart-1", type: "metrics", citationIds: [source!.id] },
    ]);
    expect(answer.answer).toContain("%%attest-artifact report-chart-1%%");
    expect(answer.answer).not.toContain("attest-block");
  });
});

describe("ThinkingResearchStrategy web source tracing", () => {
  function tracingSearchProvider(): SearchProvider {
    return {
      search: async (query, options) => {
        options?.onSourceSelection?.({
          mode: "thinking",
          deadlineMs: options.deadlineMs ?? 0,
          perSourceLimit: options.perSourceLimit ?? 0,
          deadlineExceeded: false,
          cancelled: false,
          intent: "academic",
          intentOrigin: "model",
          sources: [
            {
              sourceId: "arxiv",
              label: "arXiv",
              activation: "auto",
              outcome: "queried",
              queryOrder: 1,
              returnedResults: 0,
            },
          ],
        });
        void query;
        return [];
      },
    };
  }

  function searchWebRounds(queries: readonly string[]) {
    return scriptedRounds((_request, index) => {
      if (index === 1) {
        return {
          items: queries.map((query, position) => ({
            type: "toolCall" as const,
            call: {
              id: `web-${position}`,
              name: "search_web",
              arguments: { query, limit: 5 },
            },
          })),
          stopReason: "tool_calls" as const,
        };
      }
      return { items: [{ type: "text" as const, text: "done" }], stopReason: "complete" as const };
    });
  }

  async function runWithSearches(queries: readonly string[]): Promise<ContextDiagnostics> {
    const { events } = await drain(
      strategy(searchWebRounds(queries), tracingSearchProvider()).execute(
        context({ searchMode: "indexAndWeb" }),
      ),
    );
    const contextEvent = events.find((event) => event.type === "context");
    expect(contextEvent).toBeDefined();
    return (contextEvent as { diagnostics: ContextDiagnostics }).diagnostics;
  }

  it("records one selection block per search_web call with its query and the thinking deadline", async () => {
    const diagnostics = await runWithSearches(["rag papers", "vector databases"]);

    expect(diagnostics.webSourceSelections).toHaveLength(2);
    expect(diagnostics.webSourceSelections?.map((entry) => entry.query)).toEqual([
      "rag papers",
      "vector databases",
    ]);
    const expected = researchModeRetrievalParameters("thinking").web;
    expect(diagnostics.webSourceSelections?.[0]).toMatchObject({
      intent: "academic",
      intentOrigin: "model",
      deadlineMs: expected.deadlineMs,
      perSourceLimit: expected.perSourceLimit,
    });
  });

  it("reports the planned source labels on each web-search tool call", async () => {
    const provider = {
      ...tracingSearchProvider(),
      searchSourceLabels: vi.fn(() => ["arXiv", "Crossref"]),
    };
    const { events } = await drain(
      strategy(
        scriptedRounds((_request, index) =>
          index === 1
            ? {
                items: [
                  {
                    type: "toolCall" as const,
                    call: {
                      id: "web-labels",
                      name: "search_web",
                      arguments: { query: "rag papers", category: "academic", recency: "month" },
                    },
                  },
                  {
                    type: "toolCall" as const,
                    call: {
                      id: "load-targets",
                      name: "load_web_pages",
                      arguments: {
                        resultIds: ["unknown"],
                        urls: [
                          "https://docs.example.com/a",
                          "https://docs.example.com/b",
                          "https://beta.example.com/c",
                        ],
                      },
                    },
                  },
                ],
                stopReason: "tool_calls" as const,
              }
            : { items: [{ type: "text" as const, text: "done" }], stopReason: "complete" as const },
        ),
        provider,
      ).execute(context({ searchMode: "indexAndWeb" })),
    );

    expect(events.find((event) => event.type === "tool-call-start")).toMatchObject({
      searchSources: ["arXiv", "Crossref"],
    });
    expect(provider.searchSourceLabels).toHaveBeenCalledWith("rag papers", {
      intent: "academic",
      recency: "month",
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool-call-start",
        id: "load-targets",
        fetchTargets: ["", "docs.example.com", "docs.example.com", "beta.example.com"],
      }),
    );
  });

  it("does not carry selections between runs", async () => {
    const first = await runWithSearches(["rag papers"]);
    const second = await runWithSearches(["vector databases"]);

    expect(first.webSourceSelections).toHaveLength(1);
    expect(second.webSourceSelections).toHaveLength(1);
    expect(second.webSourceSelections?.[0].query).toBe("vector databases");
  });

  it("caps the traced searches and reports how many were omitted", async () => {
    const queries = Array.from({ length: 23 }, (_unused, index) => `query ${index}`);
    const diagnostics = await runWithSearches(queries);

    expect(diagnostics.webSourceSelections).toHaveLength(20);
    expect(diagnostics.omittedWebSourceSelections).toBe(3);
    expect(diagnostics.webSourceSelections?.at(-1)?.query).toBe("query 19");
  });

  it("stores the answer scope's request totals only when the scope has searched", async () => {
    const sourceOf = (query: string) => (query.includes("rag") ? "arxiv" : "brave");
    const base: SearchProvider = {
      search: async (query, options) => {
        options?.meter?.recordSearch();
        options?.meter?.recordRequest(sourceOf(query), "queried");
        return [];
      },
    };
    const root = new WebRequestLedger();
    const scoped = vi.fn(() => scopeSearchProvider(base, root));
    const run = async (rounds: ReturnType<typeof searchWebRounds>) => {
      const { events } = await drain(
        strategy(rounds, { ...base, scoped }).execute(context({ searchMode: "indexAndWeb" })),
      );
      const contextEvent = events.find((event) => event.type === "context");
      return (contextEvent as { diagnostics: ContextDiagnostics }).diagnostics;
    };

    const searched = await run(searchWebRounds(["rag papers", "vector databases"]));
    const idle = await run(searchWebRounds([]));

    expect(searched.webRequests).toMatchObject({
      searches: 2,
      requests: 2,
      bySource: {
        arxiv: { requests: 1, failed: 0, cached: 0 },
        brave: { requests: 1, failed: 0, cached: 0 },
      },
    });
    expect(root.totals().searches).toBe(2);
    expect(scoped).toHaveBeenCalledTimes(2);
    expect(idle.webRequests).toBeUndefined();
  });

  it("omits the field entirely when the run performs no web search", async () => {
    const { events } = await drain(
      strategy(
        scriptedRounds(() => ({
          items: [{ type: "text" as const, text: "done" }],
          stopReason: "complete" as const,
        })),
        tracingSearchProvider(),
      ).execute(context({ searchMode: "indexAndWeb" })),
    );
    const contextEvent = events.find((event) => event.type === "context");
    const diagnostics = (contextEvent as { diagnostics: ContextDiagnostics }).diagnostics;

    expect(diagnostics.webSourceSelections).toBeUndefined();
  });
});

describe("ThinkingResearchStrategy media tool availability", () => {
  it("offers image search in a web chat when an external image source is enabled", async () => {
    const rounds = scriptedRounds(() => ({
      items: [{ type: "text" as const, text: "done" }],
      stopReason: "complete" as const,
    }));
    const imageSearch = {
      enabledImageSources: () => [
        { descriptor: { id: "commons", label: "Commons" }, searchImages: async () => [] },
      ],
    };

    await drain(
      strategy(
        rounds,
        { search: vi.fn().mockResolvedValue([]) },
        {
          imageSearch: imageSearch as never,
        },
      ).execute(context({ searchMode: "indexAndWeb" })),
    );

    expect(rounds.requests[0]?.tools?.map((tool) => tool.function.name)).toContain("search_images");
  });

  it("allows remote image queries only in web modes or for questions with image terms", async () => {
    const cases = [
      ["indexOnly", "Describe the history of this building.", false],
      ["indexOnly", "Chart the building's energy use.", false],
      ["indexOnly", "Draw a diagram of the building.", false],
      ["indexOnly", "Show images of the building.", true],
      ["indexOnly", "Покажи фотографии здания.", true],
      ["indexOnly", "Покажи фото здания.", true],
      ["indexOnly", "Show me photographs of the building.", true],
      ["indexOnly", "Explain the big picture of the project.", false],
      ["indexOnly", "Give me a picture of the risks described in my notes.", false],
      ["indexOnly", "Show me pictures of the building.", true],
      ["indexAndWeb", "Describe the history of this building.", true],
      ["webOnly", "Describe the history of this building.", true],
    ] as const;
    for (const [searchMode, question, allowsRemote] of cases) {
      const rounds = scriptedRounds((_request, index) =>
        index === 1
          ? {
              items: [
                {
                  type: "toolCall",
                  call: {
                    id: "image",
                    name: "search_images",
                    arguments: { query: "old building" },
                  },
                },
              ],
              stopReason: "tool_calls",
            }
          : { items: [{ type: "text", text: "Done." }], stopReason: "complete" },
      );
      const searchImages = vi.fn(async () => []);
      const imageSearch = {
        enabledImageSources: () => [
          { descriptor: findWebSourceDescriptor(WIKIMEDIA_COMMONS_SOURCE_ID)!, searchImages },
        ],
      };

      await drain(
        strategy(rounds, { search: vi.fn().mockResolvedValue([]) }, { imageSearch }).execute(
          context({ question, searchMode }),
        ),
      );

      expect
        .soft(searchImages.mock.calls.length > 0, `${searchMode}: ${question}`)
        .toBe(allowsRemote);
    }
  });

  it("does not offer image search for indexed document images without an enabled image resource", async () => {
    const rounds = scriptedRounds(() => ({
      items: [{ type: "text" as const, text: "done" }],
      stopReason: "complete" as const,
    }));
    const documentImages = vi.fn(async () => []);

    await drain(
      strategy(rounds, undefined, { documentImages }).execute(
        context({ contextPaths: ["Notes/diagram.md"] }),
      ),
    );

    expect(rounds.requests[0]?.tools?.map((tool) => tool.function.name)).not.toContain(
      "search_images",
    );
  });
});

describe("ThinkingResearchStrategy clean answer", () => {
  const fact = retrieved("c1", markdownSource("Notes/Fact.md"), "The fact.");

  function factRetriever() {
    return {
      search: async () => ({
        chunks: [fact],
        citations: [citation("c1", fact.source)],
        usedFallback: false,
      }),
    };
  }

  function toolRound(index: number, name = "search_index"): ModelRoundResult {
    return {
      items: [
        {
          type: "toolCall" as const,
          call: { id: `${index}`, name, arguments: { query: `q${index}` } },
        },
      ],
      stopReason: "tool_calls" as const,
    };
  }

  function textRound(text: string): ModelRoundResult {
    return { items: [{ type: "text" as const, text }], stopReason: "complete" as const };
  }

  it("streams the main round events in order through a clean-context answer", async () => {
    const modelRound = scriptedRounds((_request, index) => {
      if (index === 1) {
        return {
          ...toolRound(index),
          usage: { inputTokens: 28, outputTokens: 9, cachedInputTokens: 7, reasoningTokens: 3 },
        };
      }
      if (index === 2) return { items: [], stopReason: "error" };
      return textRound("Clean answer [c1].");
    });

    const { events, outcome } = await drain(
      strategy(modelRound, undefined, { retriever: factRetriever() }).execute(context()),
    );

    expect(outcome).toEqual({ kind: "completed" });
    expect(modelRound.requests).toHaveLength(3);
    expect(events.filter((event) => event.type === "round")).toEqual([
      { type: "round", round: 1, limit: 30 },
      { type: "round", round: 1, limit: 30, inputTokens: 28, outputTokens: 9 },
      { type: "round", round: 2, limit: 30 },
      { type: "round", round: 2, limit: 30, inputTokens: 0, outputTokens: 0 },
    ]);
  });

  it("limits the pictures of a run by its thinking level, balanced when it has none", async () => {
    const limits: number[] = [];
    for (const thinkingLevel of ["conservative", "thorough", undefined] as const) {
      const modelRound = scriptedRounds(() => textRound("Answer."));
      await drain(
        strategy(modelRound, undefined, {
          retriever: factRetriever(),
          pictures: fakePictureServices(),
          toolsetFactory: (options) => {
            limits.push(options.images?.queue.remaining ?? -1);
            return createResearchToolRegistry(options);
          },
        }).execute(context({ ...(thinkingLevel ? { thinkingLevel } : {}) })),
      );
    }

    expect(limits).toEqual([6, 24, 12]);
  });

  it("tells a clean-context answer that no picture is in view and drops the crop it writes", async () => {
    const fence = '```attest-figure\n{"imageId": "img_1", "crop": [0.1, 0.1, 0.5, 0.5]}\n```';
    const modelRound = scriptedRounds((_request, index) => {
      if (index === 1) {
        return {
          items: [
            ...toolRound(1).items,
            {
              type: "toolCall" as const,
              call: {
                id: "v",
                name: "fetch_images",
                arguments: { urls: ["https://i.example.org/a.png"] },
              },
            },
          ],
          stopReason: "tool_calls" as const,
        };
      }
      return index === 2
        ? { items: [], stopReason: "error" }
        : textRound(`Clean answer [c1].\n\n${fence}`);
    });

    const { events } = await drain(
      strategy(modelRound, { search: async () => [] } as unknown as SearchProvider, {
        retriever: factRetriever(),
        pictures: fakePictureServices(),
      }).execute(context({ searchMode: "indexAndWeb" })),
    );

    const clean = modelRound.requests[2]!;
    const complete = events.find((event) => event.type === "complete");
    if (complete?.type !== "complete") throw new Error("no completion");
    expect(clean.messages.some((message) => message.content === NO_PICTURES_IN_VIEW)).toBe(true);
    const [gallery] = complete.answer.artifacts ?? [];
    const image = gallery?.type === "image-gallery" ? gallery.images[0] : undefined;
    expect(image).toMatchObject({ fullUrl: "https://i.example.org/a.png" });
    expect(image).not.toHaveProperty("crop");
  });

  it("keeps the chat's attached pictures viewable and placeable, also in a clean-context answer", async () => {
    const fileSystem = new MemoryFileSystem();
    const source = {
      store: new FileChatImageStore({ fileSystem }),
      owner: { kind: "chat" as const, id: "chat-1" },
    };
    const picture = (chatImage: string) => ({
      id: chatImage,
      chatImage,
      mimeType: "image/png" as const,
      width: 40,
      height: 30,
      bytes: 24,
      name: `${chatImage}.png`,
    });
    for (const id of ["new", "old"]) {
      await source.store.save(source.owner, id, pngBytes(40, 30), "image/png");
    }
    const fence = '```attest-figure\n{"imageId": "img_1", "crop": [0.1, 0.1, 0.5, 0.5]}\n```';
    const modelRound = scriptedRounds((_request, index) => {
      if (index === 1) {
        return {
          items: [
            ...toolRound(1).items,
            {
              type: "toolCall" as const,
              call: { id: "v", name: "fetch_images", arguments: { imageIds: ["img_2"] } },
            },
          ],
          stopReason: "tool_calls" as const,
        };
      }
      return index === 2
        ? { items: [], stopReason: "error" }
        : textRound(`Clean answer [c1].\n\n${fence}`);
    });
    const pictures = fakePictureServices();
    const attachments = [picture("new")];

    const { events } = await drain(
      strategy(modelRound, undefined, {
        retriever: factRetriever(),
        pictures,
        chatImages: source,
      }).execute({
        ...context({ attachments, earlierAttachments: [picture("old"), picture("new")] }),
        userImages: await loadUserImages(source, attachments),
      }),
    );

    const [first, , clean] = modelRound.requests;
    const viewed = first!.messages.flatMap((message) =>
      message.images ? [message.images.map((image) => image.handle)] : [],
    );
    expect(viewed).toEqual([["img_1"], ["img_2"]]);
    expect(first!.messages[0]?.content).toContain("img_2 | earlier turn | old.png");
    expect(pictures.loader.load).not.toHaveBeenCalled();
    expect(clean!.messages.some((message) => message.content === NO_PICTURES_IN_VIEW)).toBe(false);
    const complete = events.find((event) => event.type === "complete");
    if (complete?.type !== "complete") throw new Error("no completion");
    const [gallery] = complete.answer.artifacts ?? [];
    expect(gallery).toMatchObject({
      images: [{ chatImage: "new", sourceUrl: "attachment", crop: { width: 0.5 } }],
    });

    const many = Array.from({ length: 14 }, (_, index) => picture(`p${index}`));
    const { attachedImages } = registerAttachedImages(
      new AnswerArtifactRegistry(),
      await loadUserImages(source, attachments),
      [...many, picture("new"), many[12]!],
    );
    expect(attachedImages.map((image) => image.name)).toEqual([
      ...many.slice(3).map((image) => image.name),
      "new.png",
    ]);
  });

  it("answers from a tool-less request when the model calls tools in the reserved round", async () => {
    const modelRound = scriptedRounds((request, index) => {
      if (request.tools?.length !== 0) return toolRound(index);
      request.onDelta?.({ type: "reasoningSummary", segmentId: "s", text: "plan" });
      return textRound("Clean answer [c1].");
    });

    const contextAssembler = {
      assemble: async () => ({
        explicitEvidence: [retrieved("attached", markdownSource("Attached.md"), "Attached fact.")],
      }),
    };
    const conversationRegistry = {
      catalog: [],
      relevantEvidence: [retrieved("earlier", markdownSource("Earlier.md"), "Earlier fact.")],
    };

    const { events, outcome } = await drain(
      strategy(modelRound, undefined, {
        retriever: factRetriever(),
        contextAssembler: contextAssembler as never,
      }).execute(context({ conversationRegistry: conversationRegistry as never })),
    );

    expect(outcome).toEqual({ kind: "completed" });
    expect(modelRound.requests).toHaveLength(31);
    const clean = modelRound.requests[30];
    expect(clean).toMatchObject({ tools: [], toolChoice: { type: "none" } });
    expect(clean.messages[0]).toEqual(modelRound.requests[0].messages[0]);
    expect(clean.messages.some((message) => message.role === "tool" || message.toolCalls)).toBe(
      false,
    );
    expect(clean.messages.at(-1)?.content).toContain(forcedAnswerEvidenceMessage([]).content);
    for (const excerpt of [
      "[attached] Attached.md\nAttached fact.",
      "[c1] Notes/Fact.md\nThe fact.",
      "[earlier] Earlier.md\nEarlier fact.",
    ]) {
      expect(clean.messages.at(-1)?.content).toContain(excerpt);
    }
    expect(events).toContainEqual({
      type: "checkpoint-promote",
      checkpointId: "round-31",
      round: 31,
    });
    expect(events).toContainEqual({ type: "reasoning", segmentId: "round-31-s", content: "plan" });
    const complete = events.find((event) => event.type === "complete");
    if (complete?.type !== "complete") throw new Error("no completion");
    expect(complete.answer).toMatchObject({
      answer: "Clean answer [c1].",
      citations: [{ id: "c1" }],
      contextDiagnostics: {
        executionStrategy: "thinking",
        thinking: { finalAnswerSource: "clean-synthesis", rounds: 30 },
      },
    });
    expect(complete.answer.contextDiagnostics?.thinking?.stopReasons).toHaveLength(30);
  });

  it("shows a cut clean answer as truncated unless the shorter retry is whole", async () => {
    const reply = (value: string, stopReason: "complete" | "length") => ({
      items: [{ type: "text" as const, text: value }],
      stopReason,
    });
    const cases = [
      {
        retry: reply("Short [c1].", "length"),
        shown: "Longer cut answer [c1].",
        flags: { isFallback: true, fallbackReason: "answer-truncated" },
        checkpoints: ["checkpoint-delta round-3", "checkpoint-promote round-3"],
      },
      {
        retry: reply("Whole [c1].", "complete"),
        shown: "Whole [c1].",
        flags: { isFallback: undefined, fallbackReason: undefined },
        checkpoints: [
          "checkpoint-delta round-3",
          "checkpoint-complete round-3",
          "checkpoint-delta round-4",
          "checkpoint-promote round-4",
        ],
      },
    ];

    for (const { retry, shown, flags, checkpoints } of cases) {
      const modelRound = scriptedRounds((_request, index) => {
        if (index === 1) return toolRound(index);
        if (index === 2) return { items: [], stopReason: "error" as const };
        return index === 3 ? reply("Longer cut answer [c1].", "length") : retry;
      });

      const { events } = await drain(
        strategy(modelRound, undefined, { retriever: factRetriever() }).execute(context()),
      );

      const complete = events.find((event) => event.type === "complete");
      if (complete?.type !== "complete") throw new Error("no completion");
      expect(complete.answer.answer).toBe(shown);
      expect({
        isFallback: complete.answer.isFallback,
        fallbackReason: complete.answer.fallbackReason,
      }).toEqual(flags);
      expect(
        events.flatMap((event) =>
          "checkpointId" in event && event.checkpointId !== "round-2"
            ? [`${event.type} ${event.checkpointId}`]
            : [],
        ),
      ).toEqual(checkpoints);
    }
  });

  it("keeps the fallback when a required tool is unsatisfied", async () => {
    const modelRound = scriptedRounds((_request, index) =>
      index === 1 ? toolRound(index) : { items: [], stopReason: "error" as const },
    );
    const required = {
      ...context({ searchMode: "indexAndWeb" }),
      policy: {
        ...POLICY,
        requiredTools: ["search_web"],
        bootstrapChoice: { type: "specific" as const, name: "search_web" },
      },
    };

    const { outcome } = await drain(
      strategy(
        modelRound,
        { search: vi.fn().mockResolvedValue([]) },
        {
          retriever: factRetriever(),
        },
      ).execute(required),
    );

    expect(modelRound.requests).toHaveLength(2);
    expect(outcome).toMatchObject({
      kind: "failed",
      failure: { reason: "provider-error" },
      answer: { evidence: [{ id: "c1" }] },
    });
  });

  it("awaits a running child after a provider error and answers from its results", async () => {
    const childFact = retrieved("child-1", markdownSource("Child.md"), "Child fact.");
    const { parent } = fakeParentRun({
      evidence: [childFact],
      citations: [citation("child-1", childFact.source)],
      provenance: [],
    });
    const finished = (runId: string, answerText: string) => ({
      ref: { sessionId: "s-1", runId },
      result: {
        state: "completed" as const,
        resultRevision: 1,
        outcome: {
          run: { status: "completed", origin: "direct" } as never,
          answerText,
          evidence: [],
          importId: `i-${runId}`,
        },
      },
    });
    let waiting = [finished("r-0", "First child.")];
    let childRunning = true;
    const acknowledged = vi.fn((results: readonly { ref: { runId: string } }[]) => {
      waiting = waiting.filter(
        (entry) => !results.some((done) => done.ref.runId === entry.ref.runId),
      );
    });
    parent.coordinator = {
      beforeModelRound: async () => waiting,
      acknowledgeResults: acknowledged,
      beforeFinalize: async () => {
        if (!childRunning) return "ready";
        childRunning = false;
        waiting = [finished("r-1", "Child answer.")];
        return "resume-with-results";
      },
    };
    const modelRound = scriptedRounds((request, index) => {
      if (request.tools?.length === 0) return textRound("Child says [child-1].");
      if (index === 1) return toolRound(index);
      request.onDelta?.({ type: "text", text: "Partial" });
      return { items: [], stopReason: "error" as const };
    });

    const { events, outcome } = await drain(
      strategy(modelRound).execute(context({ subAgentParent: parent })),
    );

    expect(outcome).toEqual({ kind: "completed" });
    expect(
      events.flatMap((event) =>
        event.type === "checkpoint-delta" || event.type === "checkpoint-complete"
          ? [`${event.type} ${event.checkpointId}`]
          : [],
      ),
    ).toEqual([
      "checkpoint-delta round-2",
      "checkpoint-complete round-2",
      "checkpoint-delta round-3",
    ]);
    const cleanMessages = modelRound.requests[2].messages;
    expect(cleanMessages.at(-3)?.content).toContain("First child.");
    expect(cleanMessages.at(-2)?.content).toContain("Child answer.");
    expect(cleanMessages.at(-1)?.content).toContain("[child-1] Child.md\nChild fact.");
    expect(acknowledged).toHaveBeenLastCalledWith([
      { ref: { sessionId: "s-1", runId: "r-1" }, resultRevision: 1 },
    ]);
    expect(events.find((event) => event.type === "complete")).toMatchObject({
      answer: { answer: "Child says [child-1].", citations: [{ id: "child-1" }] },
    });
  });

  it("ends the turn as cancelled when Stop arrives during the child wait or the clean request", async () => {
    for (const stopAt of ["child-wait", "clean-request"] as const) {
      const controller = new AbortController();
      const stop = (): never => {
        controller.abort();
        throw new DOMException("Cancelled", "AbortError");
      };
      const { parent } = fakeParentRun();
      parent.coordinator.beforeFinalize = async (signal) =>
        stopAt === "child-wait" && signal ? stop() : "ready";
      const modelRound = scriptedRounds((request, index) => {
        if (request.tools?.length === 0) return stop();
        return index === 30 && stopAt === "clean-request" ? textRound("") : toolRound(index);
      });

      const { events, outcome } = await drain(
        strategy(modelRound, undefined, { retriever: factRetriever() }).execute(
          context({ signal: controller.signal, subAgentParent: parent }),
        ),
      );

      expect(modelRound.requests, stopAt).toHaveLength(stopAt === "child-wait" ? 30 : 31);
      expect(outcome, stopAt).toEqual({ kind: "cancelled" });
      expect(events.some((event) => event.type === "complete")).toBe(false);
    }
  });

  it("keeps the fallback when the child hooks keep failing", async () => {
    const { parent } = fakeParentRun();
    parent.coordinator.beforeModelRound = async () => {
      throw new Error("Results are unreadable.");
    };
    const modelRound = scriptedRounds(() => textRound("must not run"));

    const { outcome } = await drain(
      strategy(modelRound).execute(context({ subAgentParent: parent })),
    );

    expect(modelRound.requests).toHaveLength(0);
    expect(outcome).toMatchObject({ kind: "failed", failure: { reason: "provider-error" } });
  });
});
