import { describe, expect, it } from "vitest";

import { RunChatWebPages } from "@adapters/chat-web";
import { ChatCompletionsRoundAdapter } from "@adapters/model-provider";
import { createResearchToolRegistry, NoteToolService, runToolLoop } from "@adapters/research-tools";
import type { SearchProvider } from "@application/ports";
import { ContextAssembler } from "@application/use-cases/chat";
import { ResearchService } from "@application/use-cases/research";
import type { ModelRoundResult } from "@core/agent";
import { chatSourceTags } from "@core/chat/chatSourceRows";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import type { RetrievedChunk } from "@core/model";
import { settle } from "../support/async";
import { realSubAgentChat, startTurn } from "../support/chatSubAgentWiring";
import { createTestSessionManager } from "../support/chatSessions";
import { documentSource, markdownSource, retrieved, webSource } from "../support/factories";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { MemoryContextFiles } from "../support/noteFakes";
import { FakeChatModel, scriptedModelRounds } from "../support/researchFakes";
import { childEvidence, executionResult, FakeSubAgentExecution } from "../support/subAgentSessions";

const PAGE_TEXT = "The alpha project released its latest results to the public this week.";

function noteChunk(path: string): RetrievedChunk {
  const source = path.endsWith(".md") ? markdownSource(path) : documentSource(path, "txt");
  return retrieved(`chunk:${path}`, source, `Alpha notes kept in ${path}.`);
}

function vault(paths: readonly string[]) {
  const files = new MemoryContextFiles(
    Object.fromEntries(paths.map((path) => [path, noteChunk(path).text])),
  );
  const extractors = [
    { supports: () => true, extract: async ({ path }: { path: string }) => [noteChunk(path)] },
  ];
  return { files, extractors };
}

function assembler(files: MemoryContextFiles, extractors: ReturnType<typeof vault>["extractors"]) {
  return new ContextAssembler({
    files,
    extractors,
    graph: { discover: () => Promise.reject(new Error("The graph is off in these runs.")) },
    generateId: (value) => value,
  });
}

function retriever(paths: readonly string[]) {
  return {
    search: async () => ({ chunks: paths.map(noteChunk), citations: [], usedFallback: false }),
  };
}

const searchProvider: SearchProvider = {
  search: async (query) => [
    {
      query,
      rank: 1,
      source: { ...webSource("https://example.com/opened"), wasContentFetched: true },
      extractedText: PAGE_TEXT,
    },
    {
      query,
      rank: 2,
      source: { ...webSource("https://example.com/listed"), wasContentFetched: false },
    },
  ],
  fetchPage: async (url) => ({
    ok: true,
    url,
    finalUrl: url,
    content: PAGE_TEXT,
    contentType: "text/plain",
    bytes: PAGE_TEXT.length,
    truncated: false,
    redirects: [],
  }),
};

async function runTurn(
  service: ResearchService,
  options: {
    mode: "instant" | "thinking";
    contextPaths: string[];
    includeActiveFile?: boolean;
  },
) {
  const { manager, repository } = createTestSessionManager({
    createResearchService: () => service,
  });
  const state = manager.createSession({
    chatModelProfileId: "model",
    searchMode: "indexAndWeb",
    researchMode: options.mode,
  });
  await manager.start(state.sessionId, {
    question: "What is the latest news about alpha today?",
    chatHistory: [],
    appendQuestion: true,
    contextPaths: options.contextPaths,
    includeActiveFile: options.includeActiveFile === true,
    ...(options.includeActiveFile ? { activeFilePath: "Notes/Active.txt" } : {}),
    includeContextDiagnostics: false,
    modelLabel: "Model",
  });
  await settle();
  const saved = await repository.loadChat(state.chatId!);
  return saved!.sourceRegistry;
}

function storageByKey(registry: ConversationSourceRegistry) {
  return Object.fromEntries(
    registry.sources.map((source) => {
      const { storage, use } = chatSourceTags(undefined, source);
      return [source.identity.canonicalKey, `${use}:${storage.join("+")}`];
    }),
  );
}

describe("recording how a chat's sources were used", () => {
  it("keeps the marks of an Instant run's attachments, vault hits and opened pages", async () => {
    const { files, extractors } = vault(["Notes/Both.txt", "Notes/Found.txt"]);
    const service = new ResearchService({
      toolsetFactory: createResearchToolRegistry,
      runToolLoop,
      modelRoundFactory: (model) => new ChatCompletionsRoundAdapter(model),
      chatModel: new FakeChatModel(),
      chatModelName: "m",
      retriever: retriever(["Notes/Both.txt", "Notes/Found.txt"]),
      searchProvider,
      webPages: new RunChatWebPages(10_000),
      contextAssembler: assembler(files, extractors),
    });

    const registry = await runTurn(service, { mode: "instant", contextPaths: ["Notes/Both.txt"] });

    expect(storageByKey(registry)).toEqual({
      "Notes/Both.txt": "read:vault-index+direct",
      "Notes/Found.txt": "read:vault-index",
      "https://example.com/opened": "read:direct",
      "https://example.com/listed": "found:",
    });
    expect(JSON.stringify(registry.sources.flatMap((source) => source.revisions))).not.toMatch(
      /readDirectly|readFromVaultIndex/u,
    );
  });

  it("keeps the marks of a tool run that reads pages directly", async () => {
    const paths = ["Notes/Active.txt", "Notes/Attached.md", "Notes/Read.txt", "Notes/Searched.txt"];
    const { files, extractors } = vault(paths);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["search_index", { query: "alpha" }],
      ["read_note", { path: "Notes/Read.txt" }],
      ["search_web", { query: "alpha" }],
      ["fetch_url", { url: "https://example.com/fetched" }],
    ];
    const rounds = scriptedModelRounds((_request, index): ModelRoundResult =>
      index === 1
        ? {
            items: calls.map(([name, args]) => ({
              type: "toolCall" as const,
              call: { id: name, name, arguments: args },
            })),
            stopReason: "tool_calls",
          }
        : { items: [{ type: "text", text: "Answer." }], stopReason: "complete" },
    );
    const service = new ResearchService({
      toolsetFactory: createResearchToolRegistry,
      runToolLoop,
      modelRoundFactory: () => rounds,
      modelRound: rounds,
      chatModel: new FakeChatModel(),
      chatModelName: "m",
      toolsEnabled: true,
      toolCapabilities: {
        calls: true,
        choiceRequired: true,
        choiceSpecific: true,
        parallelCalls: true,
      },
      retriever: retriever(["Notes/Active.txt", "Notes/Attached.md", "Notes/Searched.txt"]),
      searchProvider,
      webPages: new RunChatWebPages(10_000),
      noteTools: new NoteToolService({
        files,
        extractors,
        getActiveFilePath: () => "Notes/Active.txt",
      }),
      contextAssembler: assembler(files, extractors),
    });

    const registry = await runTurn(service, {
      mode: "thinking",
      contextPaths: ["Notes/Attached.md"],
      includeActiveFile: true,
    });

    expect(storageByKey(registry)).toEqual({
      "Notes/Active.txt": "read:vault-index+direct",
      "Notes/Attached.md": "read:vault-index+direct",
      "Notes/Read.txt": "read:direct",
      "Notes/Searched.txt": "read:vault-index",
      "https://example.com/opened": "found:",
      "https://example.com/listed": "found:",
      "https://example.com/fetched": "read:direct",
    });
  });

  it("marks what a sub-agent of a direct run read, and nothing for carried evidence", async () => {
    const chat = realSubAgentChat(new MemoryFileSystem(), undefined, { keepsPagesOfRun: true });
    const state = chat.manager.createSession({
      chatModelProfileId: "model",
      searchMode: "indexAndWeb",
      researchMode: "thinking",
    });
    const execution = new FakeSubAgentExecution();
    const { request } = await startTurn(chat, state.sessionId, "Delegate", execution);
    const delegator = request.subAgentDelegator!;
    const session = await delegator.create({ createRequestId: "create-a", title: "Task" });
    const id = session.subAgentSessionId;
    const first = await delegator.run(id, { type: "initial", task: "Find" }, "submit-a");
    const vaultItem = (name: string, tool: string) =>
      childEvidence(name, { tool, source: { kind: "markdown", path: `${name}.md`, title: name } });
    await settle();
    execution.finish(0, {
      ...executionResult("Findings [searched]."),
      evidence: [
        childEvidence("page", { tool: "fetch_web_page" }),
        childEvidence("listed"),
        vaultItem("noted", "read_note"),
        vaultItem("searched", "search_index"),
      ],
    });
    await settle();
    const result = await delegator.getResult(id, first.runId);
    if (result.state !== "completed") throw new Error("The child run did not complete.");
    const carried = result.outcome.evidence.find(
      (entry) => entry.subAgentEvidenceId === "searched",
    )!.conversationEvidenceId;
    const followUp = await delegator.continue(id, { type: "follow-up", task: "More" }, "submit-b");
    await settle();
    execution.finish(1, {
      ...executionResult(`Still [${carried}].`),
      evidence: [{ ...(vaultItem("searched", "read_note") as object), id: carried }],
    });
    await settle();
    await delegator.getResult(id, followUp.runId);
    await settle();

    expect(storageByKey(state.sourceRegistry)).toEqual({
      "https://example.com/page": "read:direct",
      "https://example.com/listed": "found:",
      "noted.md": "read:direct",
      "searched.md": "read:vault-index",
    });
  });
});
