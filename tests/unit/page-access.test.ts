import type { CompositionContext } from "@apps/obsidian/composition/CompositionContext";
import { resolveChatWebEmbedding } from "@apps/obsidian/composition/indexingFactory";
import {
  EMBEDDING_PROBE_TIMEOUT_MS,
  resolvePageAccess,
} from "@apps/obsidian/composition/pageAccess";
import { runPastDeadline } from "../support/timers";

vi.mock("@apps/obsidian/composition/indexingFactory", () => ({
  resolveChatWebEmbedding: vi.fn(),
}));
vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const context = {} as CompositionContext;

function embeddingAnswering(embed: () => Promise<{ embeddings: number[][]; model: string }>) {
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

  it("reads directly when the model does not answer within the probe deadline", async () => {
    embeddingAnswering(() => new Promise(() => {}));

    await expect(
      runPastDeadline(EMBEDDING_PROBE_TIMEOUT_MS, () => resolvePageAccess(context)),
    ).resolves.toBe("direct");
  });
});
