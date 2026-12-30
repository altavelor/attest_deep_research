import { ThinkingResearchStrategy } from "@application/use-cases/research/strategies/ThinkingResearchStrategy";
import type {
  ResearchExecutionContext,
  ResearchStrategyDeps,
} from "@application/use-cases/research/strategies/ResearchStrategy";
import { createMcpTurnToolset, McpApprovalBroker } from "@application/use-cases/mcp";
import type { ChatWebPages, McpTurnToolset } from "@application/ports";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { confirmMcpLaunch, McpConnectionPool, mcpLaunchConfirmed } from "@adapters/mcp";
import type { ModelRoundRequest, ModelRoundResult } from "@core/agent";
import type { McpServerProfile, McpServerRole, McpToolApproval } from "@core/mcp";
import { researchModeRetrievalParameters } from "@core/research";
import { collectAsync } from "./async";
import { fixedNow } from "./factories";
import { createFakeMcpServer, type FakeMcpRequest, type FakeMcpScript } from "./mcpFakeServer";
import { createFakeMcpLaunchTrust, createFakeMcpProcessLauncher } from "./mcpFakeProcess";
import { mcpProfileWithTools } from "./mcpProfiles";
import { FakeRetriever, scriptedModelRounds } from "./researchFakes";

export const TOOL = "mcp_tracker_search_issues";
export const SECRET = "sk-live-0123456789";
export const FINAL: ModelRoundResult = {
  items: [{ type: "text", text: "Done." }],
  stopReason: "complete",
};

/** Builds the tracker profile with one read-only tool, one skill and one resource. */
export function trackerProfile(toolApproval: McpToolApproval = "allow-all"): McpServerProfile {
  const profile = mcpProfileWithTools(
    "tracker",
    "Трекер задач (tracker)",
    [
      {
        name: "search_issues",
        inputSchema: { type: "object", properties: { query: { type: "string" } } },
        readOnlyHint: true,
      },
    ],
    {
      prompts: [
        { name: "triage_bug", title: "Triage", arguments: [{ name: "id", required: true }] },
      ],
      resources: [{ uri: "tracker://docs/labels.md", name: "labels.md", title: "Labels" }],
    },
  );
  return { ...profile, toolApproval };
}

/** Returns a model round that calls the tracker search tool once. */
export function callRound(id: string): ModelRoundResult {
  return {
    items: [{ type: "toolCall", call: { id, name: TOOL, arguments: { query: "pdf" } } }],
    stopReason: "tool_calls",
  };
}

/** Builds an MCP turn toolset over a fake HTTP server, or a fake local process with `stdio`, whose stored profile a test may replace mid-turn. */
export function harness(
  options: {
    approval?: McpToolApproval;
    script?: FakeMcpScript;
    stdio?: boolean;
    confirmed?: boolean;
    usage?: string;
    role?: McpServerRole;
    toolText?: string;
  } = {},
) {
  const server = createFakeMcpServer({
    sessionId: "s-1",
    ...options.script,
    results: {
      "tools/call": () => ({
        content: [{ type: "text", text: options.toolText ?? "PDF export issue #7" }],
      }),
      ...options.script?.results,
    },
  });
  const local = createFakeMcpProcessLauncher({
    results: {
      "tools/call": () => ({ content: [{ type: "text", text: `token ${SECRET} issue #7` }] }),
    },
  });
  const trust = createFakeMcpLaunchTrust();
  const client = new McpConnectionPool({
    fetch: server.fetch,
    desktop: true,
    clientInfo: { name: "attest", version: "test" },
    processLauncher: local.launcher,
    launchTrust: trust,
  });
  const approvals = new McpApprovalBroker();
  const profile = trackerProfile(options.approval);
  const state = {
    profile: {
      ...profile,
      role: options.role ?? profile.role,
      usage: options.usage ?? "",
      transport: options.stdio
        ? {
            kind: "stdio",
            command: "tracker-mcp",
            args: [],
            env: [{ name: "TRACKER_TOKEN", value: SECRET, secret: true }],
          }
        : {
            kind: "streamable-http",
            url: "https://tracker.example/mcp",
            headers: [{ name: "Authorization", value: `Bearer ${SECRET}`, secret: true }],
          },
    } as McpServerProfile,
  };
  if (options.confirmed !== false) confirmMcpLaunch(trust, state.profile);
  const mcp = createMcpTurnToolset({
    servers: [{ profile: state.profile, enabled: true, overridden: false }],
    desktop: true,
    chatSessionId: "chat-1",
    launchAllowed: (candidate) => mcpLaunchConfirmed(trust, candidate),
    client,
    approval: approvals,
    current: () => ({ profile: state.profile, enabled: true, overridden: false }),
  });
  const calls = () =>
    options.stdio
      ? local.spawns.flatMap((spawn) =>
          spawn.process
            .requests("tools/call")
            .map((body): FakeMcpRequest => ({ httpMethod: "STDIO", headers: {}, body })),
        )
      : server.requests.filter((request) => request.body?.method === "tools/call");
  return { server, approvals, state, mcp, calls, trust, local };
}

/** Picks the model round to answer a request: from a list by the round number, or by a function of the request. */
export type ScriptedRounds =
  ModelRoundResult[] | ((request: ModelRoundRequest, index: number) => ModelRoundResult);

/** Runs one Thinking turn with scripted model rounds and exposes the tool messages the model received. */
export function run(
  mcp: McpTurnToolset | undefined,
  rounds: ScriptedRounds,
  signal?: AbortSignal,
  options: { webPages?: ChatWebPages } = {},
) {
  const modelRound = scriptedModelRounds((request: ModelRoundRequest, index) =>
    typeof rounds === "function" ? rounds(request, index) : (rounds[index - 1] ?? FINAL),
  );
  const deps = {
    chatModelName: "m",
    chatOptions: {},
    modelRound,
    modelRoundFactory: () => modelRound,
    retriever: new FakeRetriever({ chunks: [], citations: [], usedFallback: false }),
    evidenceLimit: 5,
    toolsetFactory: createResearchToolRegistry,
    ...(options.webPages ? { webPages: options.webPages } : {}),
    toolsEnabled: true,
    toolCapabilities: {
      calls: true,
      choiceRequired: true,
      choiceSpecific: true,
      parallelCalls: true,
    },
    now: fixedNow,
  } as unknown as ResearchStrategyDeps;
  const ctx: ResearchExecutionContext = {
    request: {
      question: "File the PDF export bug",
      mode: "thinking",
      includeContextDiagnostics: true,
      ...(mcp ? { mcp } : {}),
      ...(signal ? { signal } : {}),
    },
    question: "File the PDF export bug",
    searchMode: "indexOnly",
    retrieval: researchModeRetrievalParameters("thinking"),
    policy: {
      strategy: "thinking",
      reason: "thinking-eligible",
      requiredTools: [],
      bootstrapChoice: { type: "auto" },
      parallelToolCalls: true,
      supportsSpecificChoice: true,
    },
  };
  const events = collectAsync(new ThinkingResearchStrategy(deps).execute(ctx));
  const toolMessages = () =>
    modelRound.requests
      .flatMap((request) => request.messages)
      .filter((message) => message.role === "tool")
      .map((message) => String(message.content));
  return { modelRound, events, toolMessages };
}
