import { chatSourcesStatus } from "@apps/obsidian/composition/chatSourcesStatus";
import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { resolveChatWebEmbedding } from "@apps/obsidian/composition/indexingFactory";
import {
  EMBEDDING_PROBE_TIMEOUT_MS,
  pageAccessForTurn,
  resolvePageAccess,
  type PageAccessTurn,
  webIndexStatusInputs,
} from "@apps/obsidian/composition/pageAccess";
import { decideWebIndexStatus } from "@core/chat/webIndexStatus";
import type { ResearchSearchMode } from "@core/research";
import { runPastDeadline } from "../support/timers";

vi.mock("@apps/obsidian/composition/indexingFactory", () => ({
  resolveChatWebEmbedding: vi.fn(),
}));
vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const webIndex = { enabled: true };
const chatModelProfiles = [
  {
    id: "tools",
    capabilities: { toolCalling: { formatDefault: { calls: true } } },
  },
  { id: "no-tools" },
];
const context = {
  getSettings: () => ({ webIndex, chatModelProfiles }),
} as unknown as CompositionContext;

function turn(overrides: Partial<PageAccessTurn> = {}): PageAccessTurn {
  return {
    mode: "thinking",
    thinkingLevel: "balanced",
    chatModelProfileId: "tools",
    searchMode: "webOnly",
    chatId: "chat",
    ...overrides,
  };
}

function embeddingAnswering(
  embed: (request?: { signal?: AbortSignal }) => Promise<{ embeddings: number[][]; model: string }>,
) {
  vi.mocked(resolveChatWebEmbedding).mockReturnValue({
    client: { embed, listModels: async () => [] },
    model: "m",
    key: "s/m",
    chunkSize: 800,
    chunkOverlap: 0,
    batchSize: 1,
  });
}

describe("choosing how a run reads pages", () => {
  it("reads through the index when the embedding model answers", async () => {
    embeddingAnswering(async () => ({ model: "m", embeddings: [[1, 0]] }));

    await expect(resolvePageAccess(context)).resolves.toBe("indexed");
  });

  it("reads directly without an embedding model or when it fails", async () => {
    vi.mocked(resolveChatWebEmbedding).mockReturnValue(null);
    await expect(resolvePageAccess(context)).resolves.toBe("direct");

    embeddingAnswering(async () => {
      throw new Error("unavailable");
    });
    await expect(resolvePageAccess(context)).resolves.toBe("direct");
  });

  it("probes only for a chat turn that searches the web, and reads directly with the index off", async () => {
    vi.mocked(resolveChatWebEmbedding).mockReturnValue(null);
    const access = (overrides: Partial<PageAccessTurn>) =>
      pageAccessForTurn(context, turn(overrides));

    await expect(access({})).resolves.toBe("direct");
    await expect(access({ searchMode: "indexAndWeb" })).resolves.toBe("direct");
    await expect(access({ searchMode: "indexOnly" })).resolves.toBe("indexed");
    await expect(access({ chatId: null })).resolves.toBe("indexed");
    webIndex.enabled = false;
    await expect(access({ searchMode: "indexOnly" })).resolves.toBe("direct");
    webIndex.enabled = true;
  });

  it("keeps the pages of a run with an MCP source in the index whatever its mode and depth, with no probe of the embedding model", async () => {
    const embed = vi.fn(async () => ({ model: "m", embeddings: [[1, 0]] }));
    embeddingAnswering(embed);
    const runs: Partial<PageAccessTurn>[] = [
      { searchMode: "webOnly" },
      { searchMode: "indexAndWeb", thinkingLevel: "conservative" },
      { mode: "instant", searchMode: "none" },
      { mode: "deep-research", chatModelProfileId: "no-tools" },
    ];

    const chosen = [];
    for (const run of runs) {
      chosen.push(
        await pageAccessForTurn(
          context,
          turn({ ...run, mcpSources: { embed: run.mode === "instant" } }),
        ),
      );
    }
    webIndex.enabled = false;
    chosen.push(await pageAccessForTurn(context, turn({ mcpSources: { embed: true } })));
    webIndex.enabled = true;

    expect(chosen).toEqual(["indexed", "indexed", "indexed", "indexed", "direct"]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("chooses the index by run mode and Thinking level, probing only for runs that use it", async () => {
    const embed = vi.fn(async () => ({ model: "m", embeddings: [[1, 0]] }));
    embeddingAnswering(embed);
    const runs: Partial<PageAccessTurn>[] = [
      { mode: "instant", thinkingLevel: "thorough" },
      { thinkingLevel: "conservative" },
      { thinkingLevel: "thorough", chatModelProfileId: "no-tools" },
      { thinkingLevel: "conservative", searchMode: "indexOnly" },
      { thinkingLevel: "balanced" },
      { thinkingLevel: "thorough" },
      { mode: "deep-research", thinkingLevel: "conservative" },
    ];

    const chosen = [];
    for (const run of runs) chosen.push(await pageAccessForTurn(context, turn(run)));

    expect(chosen).toEqual([
      "direct",
      "direct",
      "direct",
      "direct",
      "indexed",
      "indexed",
      "indexed",
    ]);
    expect(embed).toHaveBeenCalledTimes(3);
  });

  it("tells the web index status of a chat without asking the embedding model", () => {
    const embed = vi.fn(async () => ({ model: "m", embeddings: [[1, 0]] }));
    embeddingAnswering(embed);
    const status = (chat: Partial<Parameters<typeof webIndexStatusInputs>[1]> = {}) =>
      decideWebIndexStatus(
        webIndexStatusInputs(context, {
          chatModelProfileId: "tools",
          researchMode: "thinking",
          ...chat,
        }),
      );
    const statuses = [
      status(),
      status({ researchMode: "deep-research", thinkingLevel: "conservative" }),
      status({ thinkingLevel: "conservative" }),
      status({ researchMode: undefined }),
      status({ chatModelProfileId: "no-tools" }),
    ];
    webIndex.enabled = false;
    statuses.push(status());
    webIndex.enabled = true;
    vi.mocked(resolveChatWebEmbedding).mockReturnValue(null);
    statuses.push(status());
    vi.mocked(resolveChatWebEmbedding).mockImplementation(() => {
      throw new Error("no server");
    });
    statuses.push(status());

    expect(statuses).toEqual([
      { kind: "on", model: "m" },
      { kind: "on", model: "m" },
      { kind: "economy" },
      { kind: "instant" },
      { kind: "instant" },
      { kind: "off" },
      { kind: "no-model" },
      { kind: "no-model" },
    ]);
    expect(embed).not.toHaveBeenCalled();
  });

  it("says whether a chat searches the vault and names the index its run would use", () => {
    const profile = (id: string, lastIndexedAt?: string) => ({ id, name: id, lastIndexedAt });
    let indexProfiles = [profile("Main", "2026"), profile("Other", "2026"), profile("New")];
    const ctx = {
      getSettings: () => ({
        webIndex: { enabled: false },
        chatModelProfiles,
        indexProfiles,
        newChatDefaults: { indexProfileId: "Main" },
      }),
      translator: { t: String },
    } as unknown as CompositionContext;
    const vault = (searchMode: ResearchSearchMode, indexProfileId?: string) =>
      chatSourcesStatus(ctx, { chatModelProfileId: "tools", searchMode, indexProfileId }).vault;

    const named = [
      vault("indexOnly", "Other"),
      vault("indexAndWeb", "New"),
      vault("webOnly"),
      vault("none"),
    ];
    indexProfiles = [profile("First"), profile("New")];
    named.push(vault("indexOnly", "New"));

    expect(named.map(({ searched, indexName }) => [searched, indexName])).toEqual([
      [true, "Other"],
      [true, "Main"],
      [false, "Main"],
      [false, "Main"],
      [true, "New"],
    ]);
  });

  it("stops the probe with the run", async () => {
    const stop = new AbortController();
    let probe: AbortSignal | undefined;
    embeddingAnswering(async (request) => {
      probe = request?.signal;
      stop.abort();
      return new Promise(() => {});
    });

    await expect(resolvePageAccess(context, stop.signal)).resolves.toBe("direct");
    expect(probe?.aborted).toBe(true);
  });

  it("reads directly when the model does not answer within the probe deadline", async () => {
    embeddingAnswering(() => new Promise(() => {}));

    await expect(
      runPastDeadline(EMBEDDING_PROBE_TIMEOUT_MS, () => resolvePageAccess(context)),
    ).resolves.toBe("direct");
  });
});
