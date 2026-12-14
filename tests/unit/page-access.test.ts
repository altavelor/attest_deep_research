import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { resolveChatWebEmbedding } from "@apps/obsidian/composition/indexingFactory";
import {
  EMBEDDING_PROBE_TIMEOUT_MS,
  pageAccessForTurn,
  resolvePageAccess,
  type PageAccessTurn,
} from "@apps/obsidian/composition/pageAccess";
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
