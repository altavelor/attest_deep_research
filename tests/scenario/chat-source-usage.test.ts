import { describe, expect, it } from "vitest";

import { RunChatWebPages } from "@adapters/chat-web";
import { ChatCompletionsRoundAdapter } from "@adapters/model-provider";
import { createResearchToolRegistry, NoteToolService, runToolLoop } from "@adapters/research-tools";
import type { ChatWebPages, SearchProvider } from "@application/ports";
import { ContextAssembler } from "@application/use-cases/chat";
import { ResearchService } from "@application/use-cases/research";
import { SubAgentExecutionAdapter } from "@application/use-cases/sub-agent";
import type { ModelRoundResult } from "@core/agent";
import { chatSourceTags } from "@core/chat/chatSourceRows";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import type { RetrievedChunk } from "@core/model";
import { settle } from "../support/async";
import { realSubAgentChat, startTurn } from "../support/chatSubAgentWiring";
import { createTestSessionManager } from "../support/chatSessions";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { documentSource, markdownSource, retrieved, webSource } from "../support/factories";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { MemoryContextFiles } from "../support/noteFakes";
import { FakeChatModel, scriptedModelRounds } from "../support/researchFakes";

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

  it("marks what a sub-agent read, by the pages of its own run, and nothing for carried evidence", async () => {
    const direct = await childSources(new RunChatWebPages(10_000), [
      ["fetch_url", { url: "https://example.com/fetched" }],
    ]);
    const indexed = await childSources(fakeChatWebPages(), [
      ["load_web_pages", { urls: ["https://example.com/fetched"] }],
      ["search_index", { query: "alpha project results" }],
    ]);
    const notes = {
      "Notes/Searched.md": "read:vault-index",
      "Notes/Noted.txt": "read:direct",
      "Notes/Both.txt": "read:vault-index+direct",
      "Notes/Chunk.txt": "read:vault-index+direct",
      "Notes/Section.txt": "read:vault-index+direct",
      "Notes/Active.txt": "read:direct",
      "https://example.com/opened": "found:",
      "https://example.com/listed": "found:",
    };

    expect({ direct, indexed }).toEqual({
      direct: { ...notes, "https://example.com/fetched": "read:direct" },
      indexed: { ...notes, "https://example.com/fetched": "read:" },
    });
  });
});

/**
 * Runs a child with the real tools over the given pages, imports its evidence through the real
 * adapter and bridge, then carries one note into a follow-up run of the same session.
 */
async function childSources(
  webPages: ChatWebPages,
  pageCalls: ReadonlyArray<[string, Record<string, unknown>]>,
) {
  const paths = ["Both", "Chunk", "Noted", "Section", "Active"].map((name) => `Notes/${name}.txt`);
  paths.push("Notes/Searched.md");
  const { files, extractors } = vault(paths);
  const indexedChunk = async ({ chunkId }: { chunkId: string }) => {
    const { source, text, contentHash } = noteChunk(chunkId.slice("chunk:".length));
    const path = "path" in source ? source.path : "";
    const read = { chunkId, sourcePath: path, chunkIndex: 0, charCount: text.length };
    return { chunks: [{ ...read, source, text, contentHash, truncated: false }] };
  };
  const childVault = {
    ...retriever(["Notes/Searched.md", "Notes/Both.txt"]),
    readIndexChunk: indexedChunk,
    readIndexSection: async (options: { chunkId: string }) => {
      const { chunks } = await indexedChunk(options);
      const range = { chunkStart: 0, chunkEnd: 0, headingPath: [] };
      return { ...range, sourcePath: chunks[0]!.sourcePath, chunks };
    },
  };
  const noteCalls = ["Noted", "Both", "Chunk", "Section"].map(
    (name): [string, Record<string, unknown>] => ["read_note", { path: `Notes/${name}.txt` }],
  );
  const childCalls: Array<[string, Record<string, unknown>]> = [
    ["search_index", { query: "alpha" }],
    ...noteCalls,
    ["read_index_chunk", { chunkId: "chunk:Notes/Chunk.txt" }],
    ["read_index_section", { chunkId: "chunk:Notes/Section.txt" }],
    ["search_web", { query: "alpha" }],
    ...pageCalls,
  ];
  let runs = 0;
  let carried = "";
  const adapter = new SubAgentExecutionAdapter({
    selectModel: () => ({
      model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
      modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
    }),
    createRunner: () => ({
      run: async () => {
        const created = createResearchToolRegistry({
          availability: {
            searchMode: "indexAndWeb",
            noteAccess: true,
            activeFileAccess: false,
            noteMutationAccess: false,
            retrieverAvailable: true,
            webProviderAvailable: true,
          },
          noteTools: new NoteToolService({ files, extractors, getActiveFilePath: () => undefined }),
          retriever: childVault,
          searchProvider,
          webPages,
        });
        runs += 1;
        if (runs > 1) {
          return { answerText: `Still [${carried}].`, snapshot: created.evidence.snapshot() };
        }
        for (const [index, [name, args]] of childCalls.entries()) {
          const call = { id: `call-${index}`, name, arguments: args };
          const outcome = await created.tools.execute(call);
          if (!outcome.ok) throw new Error(`${name} failed: ${outcome.error.message}`);
        }
        created.evidence.registerNoteEvidence(
          {
            evidenceId: "chunk:Notes/Active.txt",
            source: noteChunk("Notes/Active.txt").source,
            content: "Alpha notes kept in Notes/Active.txt.",
          },
          { callId: "active", tool: "get_active_note" },
        );
        return { answerText: "Findings.", snapshot: created.evidence.snapshot() };
      },
    }),
    now: () => new Date("2026-10-26T10:00:00.000Z"),
  });
  const chat = realSubAgentChat(new MemoryFileSystem());
  const state = chat.manager.createSession({
    chatModelProfileId: "model",
    searchMode: "indexAndWeb",
    researchMode: "thinking",
  });
  const { request } = await startTurn(chat, state.sessionId, "Delegate", adapter);
  const delegator = request.subAgentDelegator!;
  const session = await delegator.create({ createRequestId: "create-a", title: "Task" });
  const id = session.subAgentSessionId;
  const finished = async (runId: string) => {
    await delegator.waitForResults([{ sessionId: id, runId }], { mode: "all", timeoutMs: 400 });
    const result = await delegator.getResult(id, runId);
    if (result.state !== "completed") throw new Error(`The child run is ${result.state}.`);
    return result.outcome;
  };
  const first = await delegator.run(id, { type: "initial", task: "Find" }, "submit-a");
  const outcome = await finished(first.runId);
  carried = outcome.evidence.find((entry) =>
    state.sourceRegistry.sources.some(
      (source) =>
        source.identity.canonicalKey === "Notes/Searched.md" &&
        source.revisions.some((revision) => revision.id === entry.conversationRevisionId),
    ),
  )!.conversationEvidenceId;
  const followUp = await delegator.continue(id, { type: "follow-up", task: "More" }, "submit-b");
  await finished(followUp.runId);
  return storageByKey(state.sourceRegistry);
}
