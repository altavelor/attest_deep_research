import { IndexResearchTool } from "@adapters/research-tools/index/IndexResearchTool";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { compositeRetriever } from "@application/research";
import { executeTool } from "@core/agent";
import type { ImageCandidate } from "@core/media";
import type { MarkdownSourceReference } from "@core/model";
import { AttestError } from "@core/errors";
import { ResearchRetriever } from "@application/contracts";
import { markdownSource, mcpWebSource, retrieved, webSource } from "../support/factories";
import { indexedPages } from "../support/indexedPages";

describe("IndexResearchTool", () => {
  it("searches the selected retriever without web or query expansion and registers visible chunks", async () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockResolvedValue({
        chunks: [
          retrieved("chunk-a", markdownSource("Notes/A.md"), "First result"),
          retrieved("chunk-b", markdownSource("Notes/Visible.md"), "x".repeat(1_200)),
        ],
        citations: [],
        usedFallback: false,
      }),
    };
    const registry = new ResearchEvidenceRegistry();
    const tool = new IndexResearchTool({ retriever, evidence: registry });

    const execution = await executeTool(tool, {
      id: "call-1",
      name: "search_index",
      arguments: { query: "  local   research  ", limit: 9 },
    });

    expect(retriever.search).toHaveBeenCalledWith("local research", {
      limit: 5,
      includeWebResults: false,
    });
    expect(execution).toMatchObject({
      ok: true,
      value: {
        query: "local research",
        results: [
          { evidenceId: "chunk-a", chunkId: "chunk-a", path: "Notes/A.md" },
          { evidenceId: "chunk-b", chunkId: "chunk-b", path: "Notes/Visible.md" },
        ],
      },
    });
    if (execution.ok) {
      expect(execution.value.results[1]?.snippet.length).toBe(1_000);
    }
    expect(registry.snapshot().evidence.map((item) => item.id)).toEqual(["chunk-a", "chunk-b"]);
  });

  it("lists the images inside the passage of a page hit and inside the offsets of a vault hit", async () => {
    const url = "https://example.com/bridge";
    const filler = "filler ".repeat(200);
    const text = `Alpha opens the guide.\n\n${filler}\n\nThe bridge spans the river.\n\n${filler}\n\nGamma closes it.`;
    const figure = (id: string, at: number): ImageCandidate => ({
      id,
      origin: "page",
      fullUrl: `https://example.com/${id}.png`,
      alt: id,
      sourceUrl: url,
      sourceLabel: "Page",
      description: `Picture ${id}`,
      descriptionSource: "alt",
      position: { kind: "offset", at },
    });
    const run = await indexedPages({ [url]: text }, {});
    await run.save(url, text, {
      images: [
        figure("alpha", 3),
        figure("bridge", text.indexOf("bridge")),
        figure("gamma", text.indexOf("Gamma")),
      ],
    });
    const vault: ResearchRetriever = {
      search: async () => ({
        chunks: [
          retrieved(
            "note",
            {
              ...(markdownSource("Notes/A.md") as MarkdownSourceReference),
              startOffset: 100,
              endOffset: 1300,
            },
            `bridge in the vault${"x".repeat(1_181)}`,
          ),
        ],
        citations: [],
        usedFallback: false,
      }),
    };
    const noteFigure = (id: string, at: number): ImageCandidate => ({
      id,
      origin: "document",
      vaultSource: { documentPath: "Notes/A.md", locator: `link:${id}.png` },
      alt: id,
      sourceUrl: "Notes/A.md",
      sourceLabel: "A.md",
      description: `Picture ${id}`,
      descriptionSource: "alt",
      position: { kind: "offset", at },
    });
    const documentImages = vi.fn(async () => [
      noteFigure("inside", 100),
      noteFigure("edge", 1099),
      noteFigure("cut", 1100),
      noteFigure("outside", 1300),
    ]);
    const artifacts = new AnswerArtifactRegistry();
    const tool = new IndexResearchTool({
      retriever: compositeRetriever(run.retriever, vault),
      evidence: run.evidence,
      pages: { ...run.pages, artifacts },
      documentImages,
      artifacts,
    });

    const execution = await executeTool(tool, {
      id: "call-1",
      name: "search_index",
      arguments: { query: "bridge" },
    });

    expect(execution).toMatchObject({
      ok: true,
      value: {
        images: [
          { description: "Picture bridge" },
          { description: "Picture inside" },
          { description: "Picture edge" },
        ],
      },
    });
    expect(documentImages).toHaveBeenCalledExactlyOnceWith("Notes/A.md");
    expect(execution.ok && execution.value.results.map((result) => result.path)).toContain(
      "Notes/A.md",
    );
  });

  it("lists only the images inside the part of a passage that the snippet kept", async () => {
    const url = "https://example.com/bridge";
    const text = `${"filler ".repeat(200)}\n\nThe bridge spans the river.\n\n${"filler ".repeat(200)}`;
    const run = await indexedPages({ [url]: text });
    const [hit] = (await run.webPages.search("bridge", { limit: 5 })).hits;
    const figure = (name: string, at: number): ImageCandidate => ({
      id: name,
      origin: "page",
      fullUrl: `https://example.com/${name}.png`,
      alt: name,
      sourceUrl: url,
      sourceLabel: "Page",
      description: `Picture ${name}`,
      descriptionSource: "alt",
      position: { kind: "offset", at },
    });
    await run.save(url, text, {
      images: [figure("kept", hit.offset + 10), figure("cut", hit.offset + 300)],
    });
    const tool = new IndexResearchTool({
      retriever: run.retriever,
      evidence: run.evidence,
      pageSearchChars: 500,
      pages: { ...run.pages, artifacts: new AnswerArtifactRegistry() },
    });

    const execution = await executeTool(tool, {
      id: "call-1",
      name: "search_index",
      arguments: { query: "bridge" },
    });

    expect(hit.text.length).toBeGreaterThan(300);
    expect(execution).toMatchObject({
      ok: true,
      value: { images: [{ description: "Picture kept" }] },
    });
    expect(execution.ok && execution.value.results[0].snippet).toHaveLength(100);
  });

  it("never shows the model the internal address of an MCP source and keeps the address of a page", async () => {
    const page = { offset: 0, ordinal: 1, fragmentCount: 1, headingPath: [] };
    const retriever: ResearchRetriever = {
      search: vi.fn().mockResolvedValue({
        chunks: [
          { ...retrieved("page", webSource("https://example.com/a"), "Page text"), page },
          { ...retrieved("mcp", mcpWebSource(), "Server text"), page },
        ],
        citations: [],
        usedFallback: false,
      }),
    };
    const tool = new IndexResearchTool({ retriever, evidence: new ResearchEvidenceRegistry() });

    const execution = await executeTool(tool, {
      id: "call-mcp",
      name: "search_index",
      arguments: { query: "client" },
    });

    expect(execution).toMatchObject({
      ok: true,
      value: {
        results: [
          { path: "https://example.com/a", source: { url: "https://example.com/a" } },
          { path: "Client record" },
        ],
      },
    });
    expect(JSON.stringify(execution)).not.toContain("mcp://");
  });

  it("returns successful empty results", async () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockResolvedValue({ chunks: [], citations: [], usedFallback: false }),
    };
    const tool = new IndexResearchTool({ retriever, evidence: new ResearchEvidenceRegistry() });

    await expect(
      executeTool(tool, {
        id: "call-empty",
        name: "search_index",
        arguments: { query: "nothing" },
      }),
    ).resolves.toMatchObject({ ok: true, value: { results: [] } });
  });

  it("maps retriever failures to a uniform retryable error", async () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockRejectedValue(new Error("secret provider detail")),
    };
    const tool = new IndexResearchTool({ retriever, evidence: new ResearchEvidenceRegistry() });

    await expect(
      executeTool(tool, {
        id: "call-failed",
        name: "search_index",
        arguments: { query: "research" },
      }),
    ).resolves.toEqual({
      ok: false,
      error: {
        code: "index-search-failed",
        message: "Index search failed.",
        retryable: true,
      },
    });
  });

  it("rejects an empty or blank query before reaching the retriever", async () => {
    const retriever: ResearchRetriever = { search: vi.fn() };
    const tool = new IndexResearchTool({ retriever, evidence: new ResearchEvidenceRegistry() });

    for (const query of ["", "   ", "\n\t", 42, null, undefined]) {
      await expect(
        executeTool(tool, {
          id: "call-empty-query",
          name: "search_index",
          arguments: { query },
        }),
      ).resolves.toMatchObject({ ok: false, error: { code: "missing-query" } });
    }
    expect(retriever.search).not.toHaveBeenCalled();
  });

  it("rejects malformed scoping arguments without calling the retriever", async () => {
    const retriever: ResearchRetriever = { search: vi.fn() };
    const tool = new IndexResearchTool({ retriever, evidence: new ResearchEvidenceRegistry() });

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ query: "q", sourcePath: 7 }, "invalid-source-path"],
      [{ query: "q", sourcePath: "x".repeat(501) }, "invalid-source-path"],
      [{ query: "q", language: 7 }, "invalid-language"],
      [{ query: "q", language: "x".repeat(41) }, "invalid-language"],
      [{ query: "q", diversify: "yes" }, "invalid-diversify"],
      [{ query: "q", limit: 1.5 }, "invalid-limit"],
      [{ query: "x".repeat(241) }, "query-too-long"],
      [{ query: "q", unexpected: true }, "unknown-property"],
    ];

    for (const [args, code] of cases) {
      await expect(
        executeTool(tool, { id: "call-invalid", name: "search_index", arguments: args }),
      ).resolves.toMatchObject({ ok: false, error: { code } });
    }
    expect(retriever.search).not.toHaveBeenCalled();
  });

  it("hides the failure detail when the selected index is missing", async () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockRejectedValue(
        new AttestError({
          code: "INDEX_UNAVAILABLE",
          message: "No index at /Users/someone/vault/.attest.",
        }),
      ),
    };
    const tool = new IndexResearchTool({ retriever, evidence: new ResearchEvidenceRegistry() });

    const execution = await executeTool(tool, {
      id: "call-missing-index",
      name: "search_index",
      arguments: { query: "research" },
    });

    expect(execution).toMatchObject({
      ok: false,
      error: { code: "index-search-failed", retryable: true },
    });
    expect(JSON.stringify(execution)).not.toContain("/Users/someone");
  });

  it("reports a degraded semantic search as a diagnostic rather than a failure", async () => {
    const retriever: ResearchRetriever = {
      search: vi.fn().mockResolvedValue({
        chunks: [retrieved("chunk-a", markdownSource("Notes/A.md"), "First result")],
        citations: [],
        usedFallback: true,
        semanticError: "embedding model unavailable",
      }),
    };
    const tool = new IndexResearchTool({
      retriever,
      evidence: new ResearchEvidenceRegistry(),
    });

    await expect(
      executeTool(tool, { id: "call-degraded", name: "search_index", arguments: { query: "q" } }),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        diagnostics: {
          usedKeywordFallback: true,
          semanticError: "embedding model unavailable",
        },
      },
      diagnostic: { usedKeywordFallback: true, semanticError: "embedding model unavailable" },
    });
  });
});
