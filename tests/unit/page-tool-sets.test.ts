import { createResearchToolRegistry } from "@adapters/research-tools";
import { chatWebPageFragments } from "@adapters/chat-web";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import type { ResearchRetriever } from "@application/contracts";
import type { ChatWebPages } from "@application/ports";
import { webEvidenceId } from "@application/sources";
import type { PageToolSet } from "@core/agent";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { paragraphs } from "../support/indexedPages";

const URL = "https://example.com/a";
const PAGE = webEvidenceId(URL);
const LONG_TEXT = "word ".repeat(8_000);

interface RunOptions {
  text?: string;
  chunkSize?: number;
  vault?: ResearchRetriever;
  webPages?: ChatWebPages;
}

async function indexedRun(pageToolSet: PageToolSet, options: RunOptions = {}) {
  const { text = paragraphs(40), chunkSize = 100, vault } = options;
  const webPages = options.webPages ?? fakeChatWebPages();
  const chunking = { chunkSize, chunkOverlap: 0 };
  const record = await webPages.save?.({
    evidenceId: PAGE,
    url: URL,
    finalUrl: URL,
    title: "Page",
    snippet: "",
    contentType: "text/plain",
    version: "first",
    truncated: false,
    status: "found",
    text,
  });
  const created = createResearchToolRegistry(
    {
      availability: {
        searchMode: vault ? "indexAndWeb" : "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        noteMutationAccess: false,
        retrieverAvailable: vault !== undefined,
        webProviderAvailable: true,
      },
      ...(vault ? { retriever: vault } : {}),
      searchProvider: { search: vi.fn(), fetchPage: vi.fn() },
      webPages,
      pageToolSet,
    },
    { pageChunking: () => chunking },
  );
  return {
    webPages,
    evidence: created.evidence as ResearchEvidenceRegistry,
    definition: (name: string) => created.tools.definitions([name])[0]!.function,
    call: async (name: string, args: Record<string, unknown>) =>
      (await created.tools.execute({ id: name, name, arguments: args })) as {
        ok: boolean;
        value?: any;
        error?: { code: string; message: string };
      },
    fragment: (ordinal: number) => chatWebPageFragments(record!, text, chunking)[ordinal]!.id,
  };
}

describe.each([
  {
    set: "basic" as const,
    neighbors: 2,
    readChars: 4_000,
    hitChars: 800,
    evidenceChars: 16_000,
    openedPages: 25,
  },
  {
    set: "full" as const,
    neighbors: 5,
    readChars: 8_000,
    hitChars: 1_200,
    evidenceChars: 32_000,
    openedPages: 40,
  },
])("the $set page tool set", (limits) => {
  it("bounds the neighbours and characters one page read returns", async () => {
    const small = await indexedRun(limits.set);
    const around = async (before: number, after: number) => {
      const read = await small.call("read_index_chunk", {
        chunkId: small.fragment(20),
        before,
        after,
      });
      return [read.value.chunks[0].chunkIndex, read.value.chunks[0].lastChunkIndex];
    };
    const long = await indexedRun(limits.set, { text: LONG_TEXT, chunkSize: 40_000 });
    const length = async (name: string, maxChars: number) => {
      const read = await long.call(name, { chunkId: PAGE, maxChars });
      return (read.value.section ?? read.value).chunks[0].text.length;
    };

    expect(await around(1, 0)).toEqual([19, 20]);
    expect(await around(10, 10)).toEqual([20 - limits.neighbors, 20 + limits.neighbors]);
    expect(await length("read_index_chunk", 100)).toBe(100);
    expect(await length("read_index_chunk", 40_000)).toBe(limits.readChars);
    if (limits.set === "full") {
      expect(await length("read_index_section", 60_000)).toBe(limits.readChars);
    }
  });

  it("cuts each page hit of a search to its share of the characters one search returns", async () => {
    const run = await indexedRun(limits.set, { text: LONG_TEXT, chunkSize: 40_000 });
    const hit = (offset: number, length: number) => ({
      evidenceId: PAGE,
      offset,
      text: LONG_TEXT.slice(offset, offset + length),
      score: 1,
    });
    vi.spyOn(run.webPages, "search").mockResolvedValue({
      hits: [...[0, 1, 2, 3].map((index) => hit(index * 2_000, 2_000)), hit(10_000, 100)],
      matches: "words",
    });

    const search = await run.call("search_index", { query: "word" });

    expect(search.value.results.map((result: any) => result.snippet.length)).toEqual([
      limits.hitChars,
      limits.hitChars,
      limits.hitChars,
      limits.hitChars,
      100,
    ]);
  });

  it("bounds the evidence of one page and the pages one answer may open", async () => {
    const run = await indexedRun(limits.set, { text: LONG_TEXT, chunkSize: 40_000 });
    expect(run.evidence.remainingWebCapacity()).toBe(limits.openedPages);

    const search = vi.spyOn(run.webPages, "search");
    for (let call = 0; call < 6; call += 1) {
      search.mockResolvedValueOnce({
        hits: [0, 1, 2, 3, 4].map((index) => {
          const offset = (call * 5 + index) * limits.hitChars;
          const text = LONG_TEXT.slice(offset, offset + limits.hitChars);
          return { evidenceId: PAGE, offset, text, score: 1 };
        }),
        matches: "words",
      });
      await run.call("search_index", { query: "word" });
    }

    const held = run.evidence.snapshot().evidence[0]!.text.length;
    expect(held).toBeLessThanOrEqual(limits.evidenceChars);
    expect(held).toBeGreaterThan(limits.evidenceChars - 200);
  });
});

describe("page tool sets of a run", () => {
  it("keeps the full-set tools of a basic run to the vault and names the depth a page needs", async () => {
    const vault = {
      search: vi.fn(),
      findInIndex: vi.fn(async () => ({ items: [] })),
      listIndexChunks: vi.fn(async () => ({ items: [] })),
      summarizeIndexSource: vi.fn(async () => null),
      readIndexSection: vi.fn(async () => null),
      readIndexChunk: vi.fn(async () => ({ chunks: [] })),
    };
    const run = await indexedRun("basic", { vault });

    for (const [name, args] of [
      ["find_in_index", { pattern: "Entry", mode: "literal", sourcePath: URL }],
      ["list_index_chunks", { sourcePath: URL }],
      ["summarize_index_source", { sourcePath: URL }],
      ["read_index_section", { chunkId: run.fragment(1) }],
    ] as const) {
      expect(await run.call(name, args)).toMatchObject({
        ok: false,
        error: {
          code: "page-needs-thorough-depth",
          message: `${name} covers vault documents only at this depth; web pages need the Thorough depth. Use search_index and read_index_chunk for them.`,
        },
      });
    }
    const found = await run.call("find_in_index", { pattern: "Entry", mode: "literal" });
    await run.call("read_index_section", { chunkId: "Notes/A.md#1" });
    await run.call("read_index_chunk", { chunkId: "Notes/A.md#1", before: 10, maxChars: 40_000 });

    expect(found.value.items).toEqual([]);
    expect(vault.findInIndex).toHaveBeenCalledOnce();
    expect(vault.readIndexSection).toHaveBeenCalledOnce();
    expect(vault.readIndexChunk).toHaveBeenCalledWith(
      expect.objectContaining({ before: 10, maxChars: 40_000 }),
    );
    expect(run.definition("find_in_index").description).toContain(
      "At this depth it covers vault documents only, not web pages.",
    );
  });

  it("states the page limits of its set in the read tools", async () => {
    const pagesOnly = await indexedRun("basic");
    const shared = await indexedRun("full", { vault: { search: vi.fn() } });
    const properties = (run: typeof pagesOnly, name: string) =>
      run.definition(name).parameters.properties as Record<string, Record<string, unknown>>;

    expect(properties(pagesOnly, "read_index_chunk")).toMatchObject({
      before: { maximum: 2 },
      after: { maximum: 2 },
      maxChars: { maximum: 4_000 },
    });
    expect(properties(shared, "read_index_section").maxChars).toMatchObject({
      maximum: 60_000,
      description: expect.stringContaining("At most 8000 on a web page."),
    });
  });

  it("leaves a direct run at the old limits whatever set is named", async () => {
    const run = await indexedRun("full", {
      webPages: { direct: true } as unknown as ChatWebPages,
    });

    expect(run.evidence.remainingWebCapacity()).toBe(25);
  });
});
