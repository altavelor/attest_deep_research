import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { RagSource } from "@adapters/research-tools/index/RagSource";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import type { ResearchRetriever } from "@application/contracts";
import { compositeRetriever } from "@application/research";
import { webEvidenceId } from "@application/sources";
import { executeTool } from "@core/agent";
import type { MarkdownSourceReference } from "@core/model";
import { IMAGE_LISTING_NOTE, type ImageCandidate } from "@core/media";
import { MAX_PAGE_EVIDENCE_CHARS } from "@core/web";
import { markdownSource, retrieved } from "../support/factories";
import { indexedPages, paragraphs, runTool } from "../support/indexedPages";

const A = "https://example.com/a";

const figure = (id: string, position: number): ImageCandidate => ({
  id,
  origin: "page",
  fullUrl: `https://example.com/${id}.png`,
  alt: id,
  sourceUrl: A,
  sourceLabel: "Page",
  description: `Picture ${id}`,
  descriptionSource: "alt",
  position: { kind: "offset", at: position },
});

async function pageTools(
  text: string,
  withVault = false,
  chunkSize?: number,
  images?: ImageCandidate[],
) {
  const run = await indexedPages({ [A]: text }, chunkSize ? { chunkSize } : {});
  if (images) await run.save(A, text, { images });
  const tools = new RagSource({
    retriever: run.retriever,
    evidence: run.evidence,
    pages: {
      ...run.pages,
      ...(images ? { artifacts: new AnswerArtifactRegistry() } : {}),
      set: "full",
      ...(withVault ? { vault: vaultOf(run) } : {}),
    },
  }).tools();
  const cited = () => run.evidence.snapshot().evidence[0]?.text ?? "";
  return { ...run, tools, cited, run: runTool.bind(null, tools) };
}

/** Stands a vault retriever next to the pages of a run. */
function vaultOf(
  run: Awaited<ReturnType<typeof indexedPages>>,
  retriever: ResearchRetriever = run.retriever,
) {
  return { retriever, ownsPage: (reference: string) => run.retriever.ownsReference(reference) };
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

/** Fills the evidence of the page from offset 2,000 on until only the given room is left. */
async function withRoom(page: Awaited<ReturnType<typeof pageTools>>, text: string, room: number) {
  const { resultId } = page.evidence.registerWebResult(
    { url: A, title: "Page", snippet: "", rank: 1 },
    { callId: "s", query: "q" },
  );
  page.evidence.upgradeWebPage(resultId, {
    content: "",
    finalUrl: A,
    truncated: false,
    callId: "s",
    version: "first",
  });
  const length = MAX_PAGE_EVIDENCE_CHARS - room - 40;
  page.evidence.addWebPassages(
    resultId,
    [{ offset: 2_000, text: text.slice(2_000, 2_000 + length) }],
    "fill",
  );
}

function vaultTools(retriever: Partial<ResearchRetriever>, images?: ImageCandidate[]) {
  const evidence = new ResearchEvidenceRegistry();
  const tools = new RagSource({
    retriever: retriever as ResearchRetriever,
    evidence,
    ...(images
      ? { documentImages: async () => images, artifacts: new AnswerArtifactRegistry() }
      : {}),
  }).tools();
  return { evidence, tools };
}

const vaultRead = (text: string, truncated = false, endOffset = 20) => ({
  chunkId: "Notes/A.md#1",
  sourcePath: "Notes/A.md",
  chunkIndex: 1,
  text,
  charCount: 20,
  truncated,
  source: {
    ...(markdownSource("Notes/A.md") as MarkdownSourceReference),
    startOffset: 10,
    endOffset,
  },
  contentHash: "file-hash",
});

describe("index tools over the vault", () => {
  it.each([
    ["read_index_chunk", { chunks: [vaultRead("Read text.")] }],
    ["read_index_section", { headingPath: [], chunks: [vaultRead("Read text.")] }],
    ["read_index_chunk", { chunks: [vaultRead("Read text.", true, 40)] }],
  ])("registers the fragment %s returns, so it can be cited", async (name, read) => {
    const noteFigure = (id: string, at: number): ImageCandidate => ({
      ...figure(id, at),
      origin: "document",
      fullUrl: undefined,
      vaultSource: { documentPath: "Notes/A.md", locator: `link:${id}.png` },
      sourceUrl: "Notes/A.md",
    });
    const { evidence, tools } = vaultTools(
      {
        readIndexChunk: async () => read as never,
        readIndexSection: async () => read as never,
      },
      [noteFigure("inside", 10), noteFigure("cut", 25), noteFigure("outside", 40)],
    );

    const result = await runTool(tools, name, { chunkId: "Notes/A.md#1" });

    expect(result.value.images).toEqual([
      expect.objectContaining({ description: "Picture inside" }),
    ]);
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

  it("lists the images inside the text a read or a find returns, not those past a cut", async () => {
    const text = paragraphs(400);
    const at = (reference: string) => text.indexOf(reference) + 3;
    const images = [
      figure("first", 10),
      figure("near", at("Entry 14 ")),
      figure("far", at("Entry 300 ")),
    ];
    const page = await pageTools(text, false, undefined, images);
    const names = (result: { value?: any }) => result.value.images?.map((i: any) => i.description);

    const found = await page.run("find_in_index", { pattern: "Entry 14 lorem", mode: "literal" });
    const chunk = await page.run("read_index_chunk", {
      chunkId: (await page.fragments(A))[14]!.id,
    });
    const narrow = await pageTools(text, false, undefined, images);
    await withRoom(narrow, text, 300);
    const [first] = await narrow.fragments(A);
    const cut = await narrow.run("read_index_section", { chunkId: first!.id, maxChars: 1_000 });

    expect(names(found)).toEqual(["Picture near"]);
    expect(names(chunk)).toEqual(["Picture near"]);
    expect(cut.value.section.chunks[0].text.length).toBeLessThan(at("Entry 14 "));
    expect(names(cut)).toEqual(["Picture first"]);
    expect(
      page.tools
        .filter((tool) => tool.definition.function.description.includes(IMAGE_LISTING_NOTE))
        .map((tool) => tool.definition.function.name)
        .sort(),
    ).toEqual(["find_in_index", "read_index_chunk", "read_index_section", "search_index"]);
  });

  it("keeps the named fragment of a neighbour read when the room is partly used", async () => {
    const text = paragraphs(400);
    const page = await pageTools(text, false, undefined, [
      figure("neighbour", text.indexOf("Entry 12 ") + 3),
      figure("target", text.indexOf("Entry 20 ") + 3),
    ]);
    const fragments = await page.fragments(A);
    const target = fragments[20]!;
    await withRoom(page, text, 300);

    const read = await page.run("read_index_chunk", { chunkId: target.id, before: 8 });

    expect(read.value.chunks[0]).toMatchObject({
      chunkId: target.id,
      text: target.text,
      ordinal: 20,
      chunkIndex: 20,
      lastChunkIndex: 20,
      truncated: true,
    });
    expect(read.value.images.map((image: { description: string }) => image.description)).toEqual([
      "Picture target",
    ]);
    expect(read.value.chunks[0]).not.toHaveProperty("spans");
    expect(read.value.chunks[0]).not.toHaveProperty("own");
    expect(page.cited()).toContain(target.text);
    expect(page.cited()).not.toContain("Entry 12 lorem");
  });

  it("refuses a read whose named fragment does not fit, recording none of it", async () => {
    const text = Array.from(
      { length: 60 },
      (_, index) => `Part ${index} ${"word ".repeat(90)}`,
    ).join("\n\n");
    const page = await pageTools(text, false, 600);
    const target = (await page.fragments(A))[1]!;
    await withRoom(page, text, 300);
    const before = page.cited();

    const read = await page.run("read_index_chunk", { chunkId: target.id });

    expect(read).toMatchObject({ ok: false, error: { code: "page-evidence-full" } });
    expect(page.cited()).toBe(before);
  });

  it("reads a section on from the part the evidence had room for", async () => {
    const text = paragraphs(400);
    const page = await pageTools(text);
    await withRoom(page, text, 300);
    const [first] = await page.fragments(A);

    const read = await page.run("read_index_section", { chunkId: first!.id, maxChars: 1_000 });

    const chunk = read.value.section.chunks[0];
    expect(chunk).toMatchObject({ truncated: true, chunkIndex: 0 });
    expect(chunk.text.length).toBeLessThan(300);
    expect(chunk.lastChunkIndex).toBe(Math.floor(chunk.text.length / first!.text.length));
    const rest = await page.retriever.readIndexSection({
      chunkId: first!.id,
      maxChars: 100,
      cursor: read.value.section.nextCursor,
    });
    expect(rest!.chunks[0]!.text).toBe(text.slice(chunk.text.length, chunk.text.length + 100));
  });

  it("refuses a passage of a page saved again after it was read", async () => {
    const page = await pageTools(paragraphs(3));
    const read = page.retriever.readIndexChunk.bind(page.retriever);
    vi.spyOn(page.retriever, "readIndexChunk").mockImplementation(async (options) => {
      const result = await read(options);
      await page.save(A, paragraphs(3, "Newer"), { version: "second" });
      return result;
    });

    const result = await page.run("read_index_chunk", { chunkId: webEvidenceId(A) });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "page-changed",
        message: "The page changed while it was being read. Read it again.",
      },
    });
    expect(page.evidence.snapshot().evidence).toEqual([]);
  });

  it("answers a read cancelled while it is being registered as cancelled", async () => {
    const page = await pageTools(paragraphs(3));
    const stop = new AbortController();
    vi.spyOn(page.webPages, "markRead").mockImplementation(async () => stop.abort());
    const tool = page.tools.find((entry) => entry.definition.function.name === "read_index_chunk")!;

    const result = await executeTool(
      tool,
      { id: "c", name: "read_index_chunk", arguments: { chunkId: webEvidenceId(A) } },
      { signal: stop.signal },
    );

    expect(result).toMatchObject({ ok: false, error: { code: "web-fetch-cancelled" } });
  });

  it("returns the page hits of a search whose vault half failed, and says so", async () => {
    const page = await pageTools(paragraphs(2), true);
    const vault = {
      search: async () => Promise.reject(new Error("Index needs a rebuild.")),
    } as ResearchRetriever;
    const tools = new RagSource({
      retriever: compositeRetriever(page.retriever, vault),
      evidence: page.evidence,
      pages: { ...page.pages, set: "full", vault: vaultOf(page, vault) },
    }).tools();

    const search = await runTool(tools, "search_index", { query: "Entry 1" });

    expect(search.value.results[0]).toMatchObject({ path: A });
    expect(search.value.diagnostics).toMatchObject({ vaultSearchFailed: true });
    expect(search).toMatchObject({ diagnostic: { vaultError: "Index needs a rebuild." } });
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
        pages: { ...run.pages, set: "full", ...(withVault ? { vault: vaultOf(run) } : {}) },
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
