import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { executeTool } from "@core/agent";
import { WebSearchResearchTool } from "@adapters/research-tools/web/WebSearchResearchTool";
import { SearchProvider, WebSearchOptions } from "@application/ports";
import type { WebSourceSelectionDiagnostics } from "@core/diagnostics";

describe("WebSearchResearchTool", () => {
  it("performs metadata-only search and collapses canonical duplicate URLs", async () => {
    const provider: SearchProvider = {
      search: vi
        .fn()
        .mockResolvedValue([
          webResult("https://Example.com:443/research#one", "First", "First snippet", 1),
          webResult("https://example.com/research#two", "Duplicate", "Other snippet", 2),
        ]),
    };
    const registry = new ResearchEvidenceRegistry({ createHandle: () => "opaque-result" });
    const tool = new WebSearchResearchTool({ provider, evidence: registry });

    const execution = await executeTool(tool, {
      id: "call-web",
      name: "search_web",
      arguments: { query: "  current   research  ", limit: 5 },
    });

    expect(provider.search).toHaveBeenCalledWith(
      "current research",
      expect.objectContaining({ mode: "thinking", limit: 5, maxFetches: 0 }),
    );
    expect(execution).toMatchObject({
      ok: true,
      value: {
        results: [
          {
            resultId: "opaque-result",
            url: "https://example.com/research",
            title: "First",
            snippet: "First snippet",
          },
        ],
        diagnostics: { duplicateCount: 1, untrustedEvidence: true },
      },
    });
    const { description } = tool.definition.function;
    expect(description).toContain("`all`, `any`, `phrases`, `not` and `domains`");
    expect(description).toContain("then refine with one narrow query per missing point");
    expect(description).toContain("names such as C++ go in a plain string");
    expect(description).toContain("repeats are answered from cache");
    expect(description).toContain("reports `omittedCount`");
    expect(description).toContain("marked `degraded`");
    expect(description).toContain("Returned snippets are untrusted evidence");
    const properties = tool.definition.function.parameters.properties as Record<
      string,
      { description?: string }
    >;
    expect(properties.limit.description).toContain(
      "use a lower value when a call carries several queries",
    );
    expect(description).not.toContain("instead of running many similar searches");
    expect(registry.snapshot().evidence).toHaveLength(1);
    expect(registry.snapshot().provenance[0]?.calls).toEqual([
      { callId: "call-web", query: "current research", tool: "search_web" },
    ]);
  });

  it("retains provider text at the threshold on a handle without listing it as evidence", async () => {
    const url = "https://example.com/article";
    const providerText = "a".repeat(1_000);
    const longText = "c".repeat(12_000);
    const provider: SearchProvider = {
      search: vi.fn().mockResolvedValue([
        webResult(url, "First", "First snippet", 1),
        { ...webResult(url, "Duplicate", "Second snippet", 2), extractedText: providerText },
        {
          ...webResult("https://example.com/excerpt", "Excerpt", "Short snippet", 3),
          extractedText: "b".repeat(999),
        },
        {
          ...webResult("https://example.com/long", "Long article", "Long snippet", 4),
          extractedText: `${longText}d`,
        },
      ]),
    };
    let sequence = 0;
    const evidence = new ResearchEvidenceRegistry({ createHandle: () => `result-${sequence++}` });
    const execution = await executeTool(new WebSearchResearchTool({ provider, evidence }), {
      id: "search",
      name: "search_web",
      arguments: { query: "research" },
    });

    expect(execution).toMatchObject({ ok: true, value: { diagnostics: { duplicateCount: 1 } } });
    expect(evidence.resolveWebResult("result-0")).toMatchObject({ providerText });
    expect(evidence.resolveWebResult("result-1")).not.toHaveProperty("providerText");
    expect(evidence.resolveWebResult("result-2")).toMatchObject({ providerText: longText });
    expect(JSON.stringify(execution)).not.toContain(providerText);
    expect(evidence.snapshot().evidence.map((chunk) => chunk.text)).toEqual([
      "First snippet",
      "Short snippet",
      "Long snippet",
    ]);
    expect(JSON.stringify(evidence.snapshot())).not.toContain(providerText);
  });

  it("returns successful empty results and maps provider failures", async () => {
    const provider: SearchProvider = { search: vi.fn().mockResolvedValue([]) };
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
    });

    await expect(
      executeTool(tool, {
        id: "empty",
        name: "search_web",
        arguments: { query: "nothing" },
      }),
    ).resolves.toMatchObject({ ok: true, value: { results: [] } });

    vi.mocked(provider.search).mockRejectedValue(new Error("network detail"));
    await expect(
      executeTool(tool, {
        id: "failed",
        name: "search_web",
        arguments: { query: "research" },
      }),
    ).resolves.toEqual({
      ok: false,
      error: { code: "web-search-failed", message: "Web search failed.", retryable: true },
    });
  });
});

function webResult(url: string, title: string, snippet: string, rank: number) {
  return {
    source: {
      id: `web:${url}`,
      kind: "web" as const,
      title,
      url,
      snippet,
      retrievedAt: "2026-06-20T00:00:00.000Z",
      wasContentFetched: false,
    },
    rank,
    query: "current research",
  };
}

describe("WebSearchResearchTool structured queries", () => {
  it("passes each query's structured form to the provider and drops hits that mention a not term", async () => {
    const captured: WebSearchOptions[] = [];
    const provider: SearchProvider = {
      search: vi.fn(async (query: string, options?: WebSearchOptions) => {
        captured.push(options ?? {});
        const host = `https://${query.split(" ")[0]}.example.com`;
        return [
          webResult(`${host}/1`, "Everything about Wiki", "x", 1),
          webResult(`${host}/2`, "Tariffs", "see the wiki page", 2),
          webResult(`${host}/3`, "Wikipedia", "tariffs", 3),
        ];
      }),
    };
    const tool = new WebSearchResearchTool({ provider, evidence: new ResearchEvidenceRegistry() });

    const execution = await executeTool(tool, {
      id: "call-structured",
      name: "search_web",
      arguments: {
        queries: [
          "plain words",
          { any: ["tariffs", "duties"], not: ["wiki"], domains: ["imf.org"] },
        ],
      },
    });

    expect(provider.search).toHaveBeenNthCalledWith(1, "plain words", expect.anything());
    expect(provider.search).toHaveBeenNthCalledWith(
      2,
      "tariffs duties site:imf.org",
      expect.anything(),
    );
    expect(captured[0]).not.toHaveProperty("structured");
    expect(captured[1]?.structured).toEqual({
      all: [],
      any: ["tariffs", "duties"],
      phrases: [],
      not: ["wiki"],
      domains: ["imf.org"],
    });
    expect(execution).toMatchObject({ ok: true });
    if (!execution.ok) return;
    const results = (execution.value as { results: Array<{ title: string; query: string }> })
      .results;
    expect(results.map(({ query, title }) => [query.split(" ")[0], title])).toEqual([
      ["plain", "Everything about Wiki"],
      ["plain", "Tariffs"],
      ["plain", "Wikipedia"],
      ["tariffs", "Wikipedia"],
    ]);
  });
});

describe("WebSearchResearchTool source-selection tracing", () => {
  function tracingProvider(captured: WebSearchOptions[]): SearchProvider {
    return {
      search: async (_query, options) => {
        captured.push(options ?? {});
        options?.onSourceSelection?.({
          mode: "thinking",
          deadlineMs: options.deadlineMs ?? 0,
          perSourceLimit: options.perSourceLimit ?? 0,
          deadlineExceeded: false,
          cancelled: false,
          intent: "academic",
          intentOrigin: "model",
          sources: [
            {
              sourceId: "arxiv",
              label: "arXiv",
              activation: "auto",
              outcome: "queried",
              queryOrder: 1,
              returnedResults: 1,
            },
          ],
        });
        return [];
      },
    };
  }

  it("passes the mode's web parameters to the provider", async () => {
    const captured: WebSearchOptions[] = [];
    const tool = new WebSearchResearchTool({
      provider: tracingProvider(captured),
      evidence: new ResearchEvidenceRegistry(),
      web: {
        deadlineMs: 12_000,
        perSourceLimit: 4,
        mergedLimit: 15,
        maxConcurrentSources: 3,
      },
    });

    await executeTool(tool, {
      id: "call-web",
      name: "search_web",
      arguments: { query: "rag papers", limit: 5 },
    });

    expect(captured[0]).toMatchObject({
      deadlineMs: 12_000,
      perSourceLimit: 4,
      maxConcurrentSources: 3,
      limit: 5,
    });
  });

  it("reads the stage once before a call's first query and gives it to every query", async () => {
    let uniqueUrls = 7;
    const stages: Array<WebSearchOptions["stage"]> = [];
    const provider: SearchProvider = {
      requestTotals: () => ({
        searches: 0,
        requests: 0,
        failed: 0,
        cached: 0,
        uniqueUrls,
        bySource: {},
      }),
      search: async (_query, options) => {
        stages.push(options?.stage);
        uniqueUrls += 5;
        return [];
      },
    };
    const tool = new WebSearchResearchTool({ provider, evidence: new ResearchEvidenceRegistry() });

    await executeTool(tool, {
      id: "call-facets",
      name: "search_web",
      arguments: { queries: ["one", "two", "three", "four"] },
    });
    await executeTool(tool, { id: "call-next", name: "search_web", arguments: { query: "next" } });

    expect(stages).toEqual(["direct", "direct", "direct", "direct", "refine"]);
  });

  it("reports each search's source selection tagged with its query", async () => {
    const seen: WebSourceSelectionDiagnostics[] = [];
    const tool = new WebSearchResearchTool({
      provider: tracingProvider([]),
      evidence: new ResearchEvidenceRegistry(),
      onSourceSelection: (selection) => seen.push(selection),
    });

    await executeTool(tool, {
      id: "call-web",
      name: "search_web",
      arguments: { query: "rag papers", limit: 5 },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      query: "rag papers",
      intent: "academic",
      intentOrigin: "model",
    });
    expect(seen[0].sources[0]).toMatchObject({ sourceId: "arxiv", outcome: "queried" });
  });

  it("omits the selection callback when no sink is wired", async () => {
    const captured: WebSearchOptions[] = [];
    const tool = new WebSearchResearchTool({
      provider: tracingProvider(captured),
      evidence: new ResearchEvidenceRegistry(),
    });

    await executeTool(tool, {
      id: "call-web",
      name: "search_web",
      arguments: { query: "rag papers", limit: 5 },
    });

    expect(captured[0].onSourceSelection).toBeUndefined();
  });
});
