import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import { describe, expect, it } from "vitest";

import { McpApprovalBroker } from "@application/use-cases/mcp";
import type { ResearchRequest } from "@application/contracts/research";
import { ResearchService } from "@application/use-cases/research";
import type { ResearchToolsetOptions } from "@application/research/toolPorts";
import type {
  SubAgentDelegator,
  SubAgentExecutionPort,
  SubAgentParentRun,
} from "@application/ports/subAgent";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { runToolLoop } from "@adapters/research-tools";
import { McpConnectionPool } from "@adapters/mcp";
import { mcpTurnToolsetFactory } from "@apps/obsidian/composition/mcpFactory";
import { mcpEvidenceId } from "@application/sources";
import { MCP_ARGUMENTS_JSON_CHARS, MCP_ERROR_MESSAGES } from "@core/mcp";
import { mcpSourceOrigin } from "@core/retrieval";
import { collectAsync, eventually, settle } from "../support/async";
import { diagnosticsHtml } from "../support/chatReport";
import { createTestSessionManager } from "../support/chatSessions";
import { fixedNow } from "../support/factories";
import { createFakeMcpServer } from "../support/mcpFakeServer";
import {
  callRound,
  FINAL,
  harness,
  run,
  SECRET,
  TOOL,
  trackerProfile,
} from "../support/mcpThinkingHarness";
import { FakeChatModel, FakeRetriever, scriptedModelRounds } from "../support/researchFakes";

describe("MCP tools in a Thinking turn", () => {
  it("offers the tool, calls the server and returns its result as untrusted data", async () => {
    const { mcp, calls } = harness();
    const { modelRound, events, toolMessages } = run(mcp, [callRound("c1")]);
    const all = await events;
    const offered = modelRound.requests[0]!.tools?.map((tool) => tool.function.name) ?? [];
    expect(offered).toContain(TOOL);
    expect(calls()[0]?.body?.params).toEqual({
      name: "search_issues",
      arguments: { query: "pdf" },
    });
    expect(toolMessages()[0]).toContain('"untrusted":true');
    expect(toolMessages()[0]).toContain("PDF export issue #7");
    expect(all).toContainEqual(
      expect.objectContaining({
        type: "tool-call-start",
        label: "Трекер задач (tracker) › search_issues",
      }),
    );
    const complete = all.find((event) => event.type === "complete");
    const diagnostics = complete?.type === "complete" ? complete.answer.contextDiagnostics : null;
    expect(diagnostics?.mcp?.calls).toEqual([
      expect.objectContaining({
        server: "Трекер задач (tracker)",
        item: "search_issues",
        ok: true,
      }),
    ]);
    const report = buildRunFlow(diagnostics!);
    const shared = JSON.stringify(report) + diagnosticsHtml(diagnostics!);
    expect(shared).not.toMatch(/PDF export issue|"query"|sk-live/u);
    expect(report.reasoning.thinkingLoop?.rounds.flatMap((round) => round.toolCalls)).toEqual([
      expect.objectContaining({ name: TOOL, arguments: { withheld: "mcp" } }),
    ]);
  });

  it("keeps the text and claimed address of an MCP source out of the diagnostics and the shared report", async () => {
    const text = "Export fails on large files.";
    const claimed = "https://example.com/news";
    const { mcp } = harness({ role: "web-search", toolText: text });
    const search = {
      items: [
        {
          type: "toolCall" as const,
          call: { id: "c1", name: TOOL, arguments: { query: "pdf", url: claimed } },
        },
      ],
      stopReason: "tool_calls" as const,
    };
    const cited = {
      items: [{ type: "text" as const, text: `Broken [${mcpEvidenceId("tracker", text)}].` }],
      stopReason: "complete" as const,
    };

    const all = await run(mcp, [search, cited]).events;
    const complete = all.find((event) => event.type === "complete");
    const answer = complete?.type === "complete" ? complete.answer : undefined;
    const diagnostics = answer!.contextDiagnostics!;

    expect(answer?.citations).toHaveLength(1);
    const shared = JSON.stringify(diagnostics) + diagnosticsHtml(diagnostics);
    expect(shared).not.toContain(text);
    expect(shared).not.toContain("example.com");
    expect(shared).not.toContain("mcp://");
  });

  it("tells the model in the first request how the user wants an enabled server used", async () => {
    const { mcp } = harness({ usage: "Look here before answering about releases." });
    const { modelRound, events } = run(mcp, []);
    await events;
    const [system] = modelRound.requests[0]!.messages;
    expect(system!.role).toBe("system");
    expect(system!.content).toContain(
      "Instructions from the user for this server:\nLook here before answering about releases.",
    );
  });

  it("waits for the user in ask mode and reports a declined call without calling", async () => {
    const allowed = harness({ approval: "ask" });
    const first = run(allowed.mcp, [callRound("c1")]);
    await eventually(() => expect(allowed.approvals.pending("chat-1")).toHaveLength(1));
    const [pending] = allowed.approvals.pending("chat-1");
    expect(pending!.request.arguments).toEqual({ query: "pdf" });
    expect(allowed.calls()).toHaveLength(0);
    allowed.approvals.resolve(pending!.id, "allow");
    await first.events;
    expect(allowed.calls()).toHaveLength(1);

    const declined = harness({ approval: "ask" });
    const second = run(declined.mcp, [callRound("c1")]);
    await eventually(() => expect(declined.approvals.pending("chat-1")).toHaveLength(1));
    declined.approvals.resolve(declined.approvals.pending("chat-1")[0]!.id, "decline");
    await second.events;
    expect(declined.calls()).toHaveLength(0);
    expect(second.toolMessages()[0]).toContain("mcp-call-declined");
    expect(second.toolMessages()[0]).toContain(MCP_ERROR_MESSAGES["mcp-call-declined"]);

    const oversized = run(declined.mcp, [
      {
        items: [
          {
            type: "toolCall",
            call: {
              id: "c9",
              name: TOOL,
              arguments: { query: "q".repeat(MCP_ARGUMENTS_JSON_CHARS) },
            },
          },
        ],
        stopReason: "tool_calls",
      },
    ]);
    await oversized.events;
    expect(oversized.toolMessages()[0]).toContain("invalid-input");
    expect(declined.approvals.pending("chat-1")).toHaveLength(0);
    expect(declined.calls()).toHaveLength(0);
  });

  it("puts a local stdio server through the same denial, approval and masking", async () => {
    const local = harness({ approval: "ask", stdio: true });
    const access = local.state.profile.modelAccess;
    local.state.profile = {
      ...local.state.profile,
      modelAccess: { ...access, deniedTools: ["search_issues"] },
    };
    const denied = run(local.mcp, [callRound("c1")]);
    await denied.events;
    expect(denied.toolMessages()[0]).toContain("mcp-item-not-permitted");

    local.state.profile = { ...local.state.profile, modelAccess: access };
    const asked = run(local.mcp, [callRound("c2")]);
    await eventually(() => expect(local.approvals.pending("chat-1")).toHaveLength(1));
    expect(local.calls()).toHaveLength(0);
    local.approvals.resolve(local.approvals.pending("chat-1")[0]!.id, "allow");
    await asked.events;
    expect(local.calls()).toHaveLength(1);
    expect(asked.toolMessages()[0]).toContain("issue #7");
    expect(asked.toolMessages()[0]).not.toContain(SECRET);
  });

  it("offers no unconfirmed local server and refuses one whose command changed mid-turn", async () => {
    expect(harness({ stdio: true, confirmed: false }).mcp.tools).toEqual([]);
    const local = harness({ stdio: true });
    expect(local.mcp.tools.map((tool) => tool.definition.function.name)).toContain(TOOL);
    local.state.profile = {
      ...local.state.profile,
      transport: { ...local.state.profile.transport, args: ["--unsafe"] },
    } as typeof local.state.profile;

    const changed = run(local.mcp, [callRound("c1")]);
    await changed.events;

    expect(changed.toolMessages()[0]).toContain("mcp-item-not-permitted");
    expect(local.local.spawns).toHaveLength(0);
  });

  it("refuses a tool denied after the offer was built and matches the denial exactly", async () => {
    const { mcp, state, calls } = harness();
    const access = state.profile.modelAccess;
    state.profile = {
      ...state.profile,
      modelAccess: { ...access, deniedTools: ["Search_issues", "search_issues​"] },
    };
    await run(mcp, [callRound("c1")]).events;
    expect(calls()).toHaveLength(1);

    state.profile = {
      ...state.profile,
      modelAccess: { ...access, deniedTools: ["search_issues"] },
    };
    const denied = run(mcp, [callRound("c2")]);
    await denied.events;
    expect(calls()).toHaveLength(1);
    expect(denied.toolMessages()[0]).toContain("mcp-item-not-permitted");
    expect(denied.toolMessages()[0]).toContain(MCP_ERROR_MESSAGES["mcp-item-not-permitted"]);

    const catalog = state.profile.catalog!;
    state.profile = { ...state.profile, modelAccess: access, catalog: { ...catalog, tools: [] } };
    const vanished = run(mcp, [callRound("c3")]);
    await vanished.events;
    expect(calls()).toHaveLength(1);
    expect(vanished.toolMessages()[0]).toContain("mcp-item-not-permitted");
  });

  it("reports a tool error with the server text", async () => {
    const { mcp } = harness({
      script: {
        results: {
          "tools/call": () => ({
            isError: true,
            content: [{ type: "text", text: `No project ${"x".repeat(480)}${SECRET}` }],
          }),
        },
      },
    });
    const failed = run(mcp, [callRound("c1")]);
    await failed.events;
    expect(failed.toolMessages()[0]).not.toContain(SECRET.slice(0, 8));
    expect(failed.toolMessages()[0]).toContain("mcp-tool-error");
    expect(failed.toolMessages()[0]).toContain(
      `${MCP_ERROR_MESSAGES["mcp-tool-error"]} No project`,
    );
  });

  it("ends a cancelled call as a cancellation and tells the server", async () => {
    const controller = new AbortController();
    const { mcp, server, calls } = harness({
      script: {
        respond: (request) =>
          request.body?.method === "tools/call"
            ? new Promise<Response>(() => undefined)
            : undefined,
      },
    });
    const cancelled = run(mcp, [callRound("c1")], controller.signal);
    await eventually(() => expect(calls()).toHaveLength(1));
    controller.abort(new DOMException("Cancelled by user", "AbortError"));
    const events = await cancelled.events;
    expect(events.map((event) => event.type)).not.toContain("complete");
    expect(cancelled.toolMessages()).toEqual([]);
    await settle();
    expect(server.requests.at(-1)?.body).toMatchObject({
      method: "notifications/cancelled",
      params: { requestId: calls()[0]!.body!.id },
    });
  });

  it("offers MCP in an Instant and a Thinking chat and builds nothing without enabled servers", async () => {
    const built: string[] = [];
    const requests: ResearchRequest[] = [];
    const { manager } = createTestSessionManager({
      createResearchService: () =>
        ({
          answer: async function* (request: ResearchRequest) {
            requests.push(request);
          },
        }) as unknown as ResearchService,
      createMcpTurnToolset: ({ chatSessionId }) => {
        built.push(chatSessionId);
        return {
          tools: [],
          sources: () => [],
          fullResult: () => undefined,
          labelOf: () => undefined,
          diagnostics: () => ({ servers: [], calls: [], omittedTools: 0 }),
        };
      },
    });
    const turn = async (researchMode: "instant" | "thinking", question = "Q") => {
      const state = manager.createSession({
        chatModelProfileId: "m",
        searchMode: "indexOnly",
        contextMode: "include",
        researchMode,
      });
      await manager.start(state.sessionId, {
        question,
        chatHistory: [],
        appendQuestion: true,
        contextPaths: [],
        includeActiveFile: false,
        includeContextDiagnostics: false,
        modelLabel: "M",
      });
      await settle();
      return state.sessionId;
    };
    const instant = await turn("instant");
    const forced = await turn("instant", "@run_subagent Q");
    const thinking = await turn("thinking");
    expect(built).toEqual([instant, forced, thinking]);
    expect(requests.map((request) => request.mcp !== undefined)).toEqual([true, true, true]);

    const server = createFakeMcpServer();
    const factory = mcpTurnToolsetFactory(
      {
        client: new McpConnectionPool({
          fetch: server.fetch,
          desktop: true,
          clientInfo: { name: "attest", version: "test" },
        }),
        approvals: new McpApprovalBroker(),
      },
      () => [{ ...trackerProfile(), enabledByDefault: false }],
      true,
    );
    expect(
      factory({
        chatSessionId: "c",
        settings: { chatModelProfileId: "m", searchMode: "indexOnly" },
      }),
    ).toBeUndefined();
    expect(server.requests).toHaveLength(0);
  });

  it("keeps MCP tools out of a sub-agent started from a Thinking turn", async () => {
    const { mcp } = harness();
    const options: ResearchToolsetOptions[] = [];
    let execution: SubAgentExecutionPort | undefined;
    const modelRound = scriptedModelRounds(() => FINAL);
    const service = new ResearchService({
      toolsetFactory: (toolset) => {
        options.push(toolset);
        return createResearchToolRegistry(toolset);
      },
      runToolLoop,
      modelRound,
      modelRoundFactory: () => modelRound,
      retriever: new FakeRetriever({ chunks: [], citations: [], usedFallback: false }),
      chatModel: new FakeChatModel([{ content: "", isComplete: true }]),
      chatModelName: "m",
      toolsEnabled: true,
      toolCapabilities: {
        calls: true,
        choiceRequired: true,
        choiceSpecific: true,
        parallelCalls: true,
      },
      now: fixedNow,
    });
    const parent = {
      parentRunId: "run-1",
      bindExecution: (port: SubAgentExecutionPort) => (execution = port),
      attachEvidence: () => undefined,
    } as unknown as SubAgentParentRun;
    await collectAsync(
      service.answer({
        question: "Q",
        mode: "thinking",
        searchMode: "indexOnly",
        mcp,
        subAgentParent: parent,
        subAgentDelegator: {} as SubAgentDelegator,
      }),
    );
    expect(options.some((toolset) => toolset.mcp === mcp)).toBe(true);
    const parentCalls = options.length;
    await execution!.run({
      sessionId: "s",
      runId: "r",
      attempt: 1,
      task: "Find it",
      sourcePolicy: {
        searchMode: "indexOnly",
        indexScope: "all-allowed",
        contextPaths: [],
        allowActiveFile: false,
        allowNoteMutation: false,
      },
      resources: [],
      limits: { maxRounds: 2, maxResultChars: 1_000, maxSearches: 1 },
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
    const child = options.slice(parentCalls);
    expect(child.length).toBeGreaterThan(0);
    expect(child.every((toolset) => toolset.mcp === undefined)).toBe(true);
  });

  it("cites a result of a search server by its evidenceId and keeps the source once the chat is saved and read", async () => {
    const { mcp } = harness({ role: "web-search", toolText: "Export fails on large files." });
    const evidenceId = mcpEvidenceId("tracker", "Export fails on large files.");
    const modelRound = scriptedModelRounds((_request, index) =>
      index === 1
        ? callRound("c1")
        : {
            items: [{ type: "text", text: `Large files break the export [${evidenceId}].` }],
            stopReason: "complete",
          },
    );
    const { manager, repository } = createTestSessionManager({
      createResearchService: () =>
        new ResearchService({
          toolsetFactory: createResearchToolRegistry,
          runToolLoop,
          modelRound,
          modelRoundFactory: () => modelRound,
          retriever: new FakeRetriever({ chunks: [], citations: [], usedFallback: false }),
          chatModel: new FakeChatModel([{ content: "", isComplete: true }]),
          chatModelName: "m",
          toolsEnabled: true,
          toolCapabilities: {
            calls: true,
            choiceRequired: true,
            choiceSpecific: true,
            parallelCalls: true,
          },
          now: fixedNow,
        }),
      createMcpTurnToolset: () => mcp,
    });
    const session = manager.createSession({
      chatModelProfileId: "m",
      searchMode: "indexOnly",
      contextMode: "include",
      researchMode: "thinking",
    });

    await manager.start(session.sessionId, {
      question: "Why does the export fail?",
      chatHistory: [],
      appendQuestion: true,
      contextPaths: [],
      includeActiveFile: false,
      includeContextDiagnostics: false,
      modelLabel: "M",
    });
    await settle();

    expect(modelRound.requests[0]!.messages[0]!.content).toContain("carries an `evidenceId`");
    const saved = await repository.loadChat(session.chatId!);
    const answer = saved?.messages.at(-1)?.answer;
    const [citation] = answer?.citations ?? [];
    expect(answer?.citations).toHaveLength(1);
    expect(answer?.answer).toContain(`[${citation!.id}]`);
    expect(mcpSourceOrigin(citation!.source)).toMatchObject({
      serverId: "tracker",
      serverName: "Трекер задач (tracker)",
      tool: "search_issues",
    });
    expect(saved?.sourceRegistry.sources.map((source) => source.identity.canonicalKey)).toEqual([
      expect.stringMatching(/^mcp:\/\/tracker\//u),
    ]);
  });

  it("never serves a repeated call from the cache", async () => {
    const { mcp, calls } = harness();
    await run(mcp, [callRound("c1"), callRound("c2")]).events;
    expect(calls()).toHaveLength(2);
  });
});
