import { RetrieverRefusal, type ResearchRetriever } from "@application/contracts";
import { compositeRetriever, type PageRetriever } from "@application/research";
import type { IndexSourceInventoryItem } from "@application/ports";
import { markdownSource, retrieved, webSource } from "../support/factories";

const ADDRESS = "https://example.com/a";

function searchResult(...chunks: ReturnType<typeof retrieved>[]) {
  return { chunks, citations: [], usedFallback: false };
}

const local = ["v1", "v2", "v3"].map((id) => retrieved(id, markdownSource(`${id}.md`), id));
const web = ["p1", "p2", "p3"].map((id) => retrieved(id, webSource(ADDRESS), id));

/** Pages two vault documents by a numeric cursor, as the vault inventory does. */
function listing(paths: string[]) {
  return vi.fn(async ({ cursor, limit }: { cursor?: string; limit: number }) => {
    const start = Number(cursor ?? 0);
    const items = paths.slice(start, start + limit).map((sourcePath) => ({ sourcePath }));
    const next = start + items.length;
    return {
      items: items as IndexSourceInventoryItem[],
      totalCount: paths.length,
      ...(next < paths.length ? { nextCursor: String(next) } : {}),
    };
  });
}

function sources() {
  const vault = {
    search: vi.fn(async () => searchResult(...local)),
    listIndexSources: listing(["a.md", "b.md"]),
    findInIndex: vi.fn(async () => ({ items: [{ sourcePath: "a.md" }], totalCount: 1 })),
    readIndexChunk: vi.fn(async () => ({ chunks: [] })),
    getIndexSourceOutline: vi.fn(async () => null),
  };
  const pages = {
    search: vi.fn(async () => ({ ...searchResult(...web), pendingPages: 1 })),
    listIndexSources: listing([ADDRESS, "https://example.com/b"]),
    findInIndex: vi.fn(async () => ({ items: [{ sourcePath: ADDRESS }], totalCount: 1 })),
    readIndexChunk: vi.fn(async () => ({ chunks: [] })),
    getIndexSourceOutline: vi.fn(async () => null),
    ownsReference: (reference: string) => reference.startsWith("web:"),
  };
  const retriever = compositeRetriever(
    pages as unknown as PageRetriever,
    vault as unknown as ResearchRetriever,
  );
  return { vault, pages, retriever };
}

describe("compositeRetriever", () => {
  it("searches only the vault when a vault path narrows the search", async () => {
    const run = sources();

    const result = await run.retriever.search("q", {
      includeWebResults: false,
      limit: 4,
      sourcePaths: ["v1.md"],
    });

    expect(result.chunks).toEqual(local);
    expect(run.vault.search).toHaveBeenCalledWith("q", {
      includeWebResults: false,
      limit: 4,
      sourcePaths: ["v1.md"],
    });
    expect(run.pages.search).not.toHaveBeenCalled();
  });

  it("ranks vault and page hits in turn, without narrowing the vault by a page address", async () => {
    const run = sources();

    const result = await run.retriever.search("q", {
      includeWebResults: false,
      limit: 4,
      sourcePaths: [ADDRESS],
    });

    expect(result.chunks.map((chunk) => chunk.id)).toEqual(["v1", "p1", "v2", "p2"]);
    expect(result.pendingPages).toBe(1);
    expect(run.vault.search).toHaveBeenCalledWith("q", { includeWebResults: false, limit: 4 });
    expect(run.pages.search).toHaveBeenCalledWith("q", {
      includeWebResults: false,
      limit: 4,
      sourcePaths: [ADDRESS],
    });
  });

  it("keeps a redacted, capped reason of a failed vault search beside the page hits", async () => {
    const run = sources();
    const search = () => run.retriever.search("q", { includeWebResults: false, limit: 4 });

    run.vault.search.mockRejectedValueOnce(new Error(""));
    const silent = await search();
    run.vault.search.mockRejectedValueOnce(new Error(`Bearer secret-token ${"x".repeat(400)}`));
    const long = await search();

    expect(silent.vaultError).toBe("Vault search failed.");
    expect(silent.chunks).toEqual(web);
    expect(long.vaultError).toMatch(/^Bearer \[redacted\] x+$/u);
    expect(long.vaultError).toHaveLength(300);
  });

  it("raises the vault failure only when the pages bring and await nothing", async () => {
    const run = sources();
    const failure = new Error("Index needs a rebuild.");
    run.vault.search.mockRejectedValue(failure);
    const search = () => run.retriever.search("q", { includeWebResults: false, limit: 4 });

    run.pages.search.mockResolvedValueOnce({ ...searchResult(), pendingPages: 1 });
    await expect(search()).resolves.toMatchObject({ chunks: [], pendingPages: 1 });
    run.pages.search.mockResolvedValueOnce({ ...searchResult(), pendingPages: 0 });
    await expect(search()).rejects.toBe(failure);
  });

  it.each([1, 2, 3, 10])(
    "lists vault documents then pages behind one cursor, %i at a time",
    async (limit) => {
      const run = sources();
      const listed: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await run.retriever.listIndexSources!({ limit, cursor });
        expect(page.totalCount).toBe(4);
        listed.push(...page.items.map((item) => item.sourcePath));
        cursor = page.nextCursor;
      } while (cursor);

      expect(listed).toEqual(["a.md", "b.md", ADDRESS, "https://example.com/b"]);
    },
  );

  it("refuses a cursor that neither source issued", async () => {
    await expect(
      sources().retriever.listIndexSources!({ limit: 2, cursor: "7" }),
    ).rejects.toMatchObject({ code: "invalid-cursor" });
  });

  it("calls a vault cursor stale once the named page is gone", async () => {
    const run = sources();
    run.pages.findInIndex.mockRejectedValue(new RetrieverRefusal("page-not-in-session", "Gone."));

    await expect(
      run.retriever.findInIndex!({
        pattern: "x",
        mode: "literal",
        limit: 10,
        sourcePath: ADDRESS,
        cursor: "v:1",
      }),
    ).rejects.toMatchObject({ code: "invalid-cursor" });
  });

  it("finds in pages first when one is named, and only in the vault for a vault path", async () => {
    const find = { pattern: "x", mode: "literal" as const, limit: 10 };
    const run = sources();

    const named = await run.retriever.findInIndex!({ ...find, sourcePath: ADDRESS });
    const all = await run.retriever.findInIndex!(find);

    expect(named.items.map((item) => item.sourcePath)).toEqual([ADDRESS, "a.md"]);
    expect(all.items.map((item) => item.sourcePath)).toEqual(["a.md", ADDRESS]);
    expect(run.vault.findInIndex).toHaveBeenCalledWith({ ...find, limit: 10, cursor: undefined });

    run.vault.findInIndex.mockResolvedValueOnce({ items: [] } as never);
    expect(await run.retriever.findInIndex!(find)).toMatchObject({ totalCount: 1 });

    run.pages.findInIndex.mockClear();
    await run.retriever.findInIndex!({ ...find, sourcePath: "a.md" });
    expect(run.pages.findInIndex).not.toHaveBeenCalled();
  });

  it("sends reads to the source their address or reference names", async () => {
    const run = sources();
    const read = { before: 0, after: 0, maxChars: 10 };

    await run.retriever.readIndexChunk!({ ...read, chunkId: "web:x#0" });
    await run.retriever.readIndexChunk!({ ...read, chunkId: "chunk-a" });
    await run.retriever.getIndexSourceOutline!(ADDRESS);

    expect(run.pages.readIndexChunk).toHaveBeenCalledWith({ ...read, chunkId: "web:x#0" });
    expect(run.vault.readIndexChunk).toHaveBeenCalledWith({ ...read, chunkId: "chunk-a" });
    expect(run.pages.getIndexSourceOutline).toHaveBeenCalledWith(ADDRESS);
    expect(run.vault.getIndexSourceOutline).not.toHaveBeenCalled();
  });
});
