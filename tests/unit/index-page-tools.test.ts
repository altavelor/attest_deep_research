import { RagSource } from "@adapters/research-tools/index/RagSource";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import type { ResearchRetriever } from "@application/contracts";
import { webEvidenceId } from "@application/sources";
import { MAX_PAGE_EVIDENCE_CHARS } from "@core/web";
import { markdownSource, retrieved } from "../support/factories";
import { indexedPages, paragraphs, runTool } from "../support/indexedPages";

const A = "https://example.com/a";

async function pageTools(text: string, withVault = false) {
  const run = await indexedPages({ [A]: text });
  const tools = new RagSource({
    retriever: run.retriever,
    evidence: run.evidence,
    pages: { ...run.pages, withVault },
  }).tools();
  const cited = () => run.evidence.snapshot().evidence[0]?.text ?? "";
  return { ...run, tools, cited, run: runTool.bind(null, tools) };
}

/** Leaves the page room for no further passage by reading its start. */
async function filled() {
  const text = paragraphs(400);
  const page = await pageTools(text);
  await page.run("read_index_chunk", {
    chunkId: webEvidenceId(A),
    after: 10,
    maxChars: MAX_PAGE_EVIDENCE_CHARS,
  });
  const record = (await page.webPages.get(webEvidenceId(A)))!;
  const { resultId } = page.evidence.registerWebResult(
    { url: A, title: record.title, snippet: "", rank: 1 },
    { callId: "s", query: "q" },
  );
  page.evidence.addWebPassages(
    resultId,
    [{ offset: 2_000, text: text.slice(2_000, 2_000 + MAX_PAGE_EVIDENCE_CHARS) }],
    "fill",
  );
  return { ...page, last: `${webEvidenceId(A)}#${(await page.fragments(A)).at(-1)!.start}` };
}

function vaultTools(retriever: Partial<ResearchRetriever>) {
  const evidence = new ResearchEvidenceRegistry();
  const tools = new RagSource({ retriever: retriever as ResearchRetriever, evidence }).tools();
  return { evidence, tools };
}

const vaultRead = (text: string) => ({
  chunkId: "Notes/A.md#1",
  sourcePath: "Notes/A.md",
  chunkIndex: 1,
  text,
  charCount: 20,
  truncated: false,
  source: markdownSource("Notes/A.md"),
  contentHash: "file-hash",
});

describe("index tools over the vault", () => {
  it.each([
    ["read_index_chunk", { chunks: [vaultRead("Read text.")] }],
    ["read_index_section", { headingPath: [], chunks: [vaultRead("Read text.")] }],
  ])("registers the fragment %s returns, so it can be cited", async (name, read) => {
    const { evidence, tools } = vaultTools({
      readIndexChunk: async () => read as never,
      readIndexSection: async () => read as never,
    });

    const result = await runTool(tools, name, { chunkId: "Notes/A.md#1" });

    const output = result.value.section ?? result.value;
    expect(output.chunks[0]).toMatchObject({ evidenceId: "Notes/A.md#1" });
    expect(output.chunks[0]).not.toHaveProperty("contentHash");
    expect(evidence.snapshot().evidence).toEqual([
      expect.objectContaining({
        id: "Notes/A.md#1",
        text: "Read text.",
        contentHash: "file-hash",
      }),
    ]);
  });

  it("keeps the longer text of a fragment first read in part", () => {
    const evidence = new ResearchEvidenceRegistry();
    const call = { callId: "c", query: "q" };
    const source = markdownSource("Notes/A.md");

    evidence.registerIndexChunk(retrieved("a", source, "Read"), call);
    evidence.registerIndexChunk(retrieved("a", source, "Read in full."), call);
    evidence.registerIndexChunk(retrieved("a", source, "Read"), call);

    expect(evidence.snapshot().evidence[0]!.text).toBe("Read in full.");
  });
});

describe("index tools over web pages", () => {
  it("makes a searched and a read fragment citable and marks the page read", async () => {
    const page = await pageTools(paragraphs(3));

    const search = await page.run("search_index", { query: "Entry 2" });
    const read = await page.run("read_index_chunk", { chunkId: search.value.results[0].chunkId });

    const evidenceId = webEvidenceId(A);
    expect(search.value.results[0]).toMatchObject({
      evidenceId,
      resultId: expect.stringContaining("result_"),
      path: A,
      source: { kind: "web", headingPath: [], ordinal: 0, fragmentCount: 3 },
    });
    expect(read.value.chunks[0]).toMatchObject({
      evidenceId,
      fragmentCount: 3,
      source: { kind: "web", title: "Page", url: A },
    });
    expect(page.cited()).toContain(read.value.chunks[0].text);
    expect((await page.webPages.get(evidenceId))!.status).toBe("read");
  });

  it("returns the context of a find match citable", async () => {
    const page = await pageTools(paragraphs(3));

    const found = await page.run("find_in_index", { pattern: "Entry 2", mode: "literal" });

    expect(found.value.items[0]).toMatchObject({ evidenceId: webEvidenceId(A) });
    expect(found.value.items[0]).not.toHaveProperty("passage");
    expect(page.cited()).toContain("Entry 2 lorem");
  });

  it("reports as refused what the evidence of a page has no room for", async () => {
    const page = await filled();

    const read = await page.run("read_index_chunk", { chunkId: page.last });
    const offset = (await page.fragments(A)).at(-1)!.start;
    vi.spyOn(page.webPages, "search").mockResolvedValue({
      hits: [{ evidenceId: webEvidenceId(A), offset, text: "Entry 399", score: 1 }],
      matches: "words",
    });
    const search = await page.run("search_index", { query: "Entry 399" });
    const found = await page.run("find_in_index", { pattern: "Entry 399", mode: "literal" });

    expect(read).toMatchObject({
      ok: false,
      error: {
        code: "page-evidence-full",
        message: "The evidence of this page is full. Cite the passages already read from it.",
      },
    });
    expect(search.value).toMatchObject({ results: [], diagnostics: { refusedResults: 1 } });
    expect(found.value).toMatchObject({
      items: [],
      refused: [{ chunkId: page.last, reason: "page-evidence-full" }],
    });
  });

  it.each([
    ["get_source_metadata", { sourcePath: A }],
    ["get_source_summary", { sourcePath: A }],
    ["list_index_urls", { sourcePath: A }],
    ["search_index_by_metadata", { pathPrefix: "https://example.com" }],
  ])("has %s say it covers the vault only when given a page address", async (name, args) => {
    const page = await pageTools(paragraphs(1), true);

    expect(await page.run(name, args)).toMatchObject({
      ok: false,
      error: {
        code: "vault-only-source",
        message: `${name} covers vault documents only and has nothing on a web page.`,
      },
    });
  });

  it("takes an address longer than a vault path and describes the tools for pages", async () => {
    const long = `https://example.com/${"p".repeat(600)}`;
    const run = await indexedPages({ [long]: paragraphs(2) });
    const tools = (withVault: boolean) =>
      new RagSource({
        retriever: run.retriever,
        evidence: run.evidence,
        pages: { ...run.pages, withVault },
      }).tools();
    const listed = await runTool(tools(false), "list_index_chunks", { sourcePath: long });
    const describe = (withVault: boolean) =>
      tools(withVault).find((tool) => tool.definition.function.name === "list_index_chunks")!;

    expect(listed.value.items).toHaveLength(2);
    expect(describe(false)).toMatchObject({
      pageScope: "pages",
      definition: {
        function: {
          description: expect.stringMatching(/^List the fragments of one loaded page/),
          parameters: {
            properties: {
              sourcePath: { maxLength: 2_048, description: "Address of a loaded page." },
            },
          },
        },
      },
    });
    expect(describe(true)).toMatchObject({
      pageScope: "vault-and-pages",
      definition: {
        function: { description: expect.stringContaining("Also covers the web pages") },
      },
    });
  });
});
