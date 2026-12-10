import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { WebSearchResearchTool } from "@adapters/research-tools/web/WebSearchResearchTool";
import { executeTool } from "@core/agent";
import { parseWebSearchInput } from "@application/research";
import { SearchProvider } from "@application/ports";
import { searchCallCharsFor } from "@core/web";

function webResult(url: string, rank: number) {
  return {
    source: {
      id: `web:${url}`,
      kind: "web" as const,
      title: `Title ${rank}`,
      url,
      snippet: `Snippet ${rank}`,
      retrievedAt: "2026-08-29T00:00:00.000Z",
      wasContentFetched: false,
    },
    rank,
    query: "q",
  };
}

function providerFor(byQuery: Record<string, string[]>): SearchProvider {
  return {
    search: vi.fn(async (query: string) =>
      (byQuery[query] ?? []).map((url, index) => webResult(url, index + 1)),
    ),
  };
}

describe("search_web batched queries", () => {
  it("answers several queries in one call and tags each result with its query", async () => {
    const provider = providerFor({
      "apple history": ["https://a.example.com/apple"],
      "microsoft history": ["https://b.example.com/microsoft"],
    });
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
    });

    const execution = await executeTool(tool, {
      id: "call-batch",
      name: "search_web",
      arguments: { queries: ["apple history", "microsoft history"] },
    });

    expect(provider.search).toHaveBeenCalledTimes(2);
    expect(execution.ok).toBe(true);
    if (!execution.ok) return;
    const value = execution.value as {
      queries?: string[];
      query?: string;
      results: Array<{ url: string; query: string }>;
    };
    expect(value.queries).toEqual(["apple history", "microsoft history"]);
    expect(value.query).toBeUndefined();
    expect(value.results.map((result) => [result.url, result.query])).toEqual([
      ["https://a.example.com/apple", "apple history"],
      ["https://b.example.com/microsoft", "microsoft history"],
    ]);
  });

  it("keeps the single-query output shape and tolerates one failing query in a batch", async () => {
    const provider: SearchProvider = {
      search: vi.fn(async (query: string) => {
        if (query === "broken") throw new Error("network");
        return [webResult("https://a.example.com/ok", 1)];
      }),
    };
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
    });

    const single = await executeTool(tool, {
      id: "call-single",
      name: "search_web",
      arguments: { query: "fine" },
    });
    expect(single).toMatchObject({ ok: true, value: { query: "fine" } });

    const batch = await executeTool(tool, {
      id: "call-mixed",
      name: "search_web",
      arguments: { queries: ["fine", "broken"] },
    });
    expect(batch).toMatchObject({
      ok: true,
      value: { diagnostics: { failedQueryCount: 1, resultCount: 1 } },
    });

    const allBroken = await executeTool(tool, {
      id: "call-broken",
      name: "search_web",
      arguments: { queries: ["broken"] },
    });
    expect(allBroken).toMatchObject({ ok: false, error: { code: "web-search-failed" } });
  });
});

describe("search_web result diagnostics", () => {
  it("counts a malformed provider result as invalid", async () => {
    const provider: SearchProvider = {
      search: vi.fn().mockResolvedValue([{ source: { kind: "web" }, rank: 1 }]),
    };
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
    });

    const execution = await executeTool(tool, {
      id: "c",
      name: "search_web",
      arguments: { query: "q" },
    });

    expect(execution).toMatchObject({
      ok: true,
      value: { diagnostics: { invalidResultCount: 1 } },
    });
  });
});

describe("search_web call size bound", () => {
  const urlsOf = (query: string) =>
    Array.from({ length: 15 }, (_, index) => `https://${query}.example.com/page-${index}`);
  const searchOutput = async (queries: string[], maxCallChars?: number) => {
    const provider = providerFor(
      Object.fromEntries(queries.map((query) => [query, urlsOf(query)])),
    );
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
      ...(maxCallChars !== undefined ? { maxCallChars } : {}),
    });
    const execution = await executeTool(tool, {
      id: "call",
      name: "search_web",
      arguments: { queries, limit: 15 },
    });
    if (!execution.ok) throw new Error("search failed");
    return execution.value as {
      results: Array<{ query: string; url: string }>;
      diagnostics: { omittedCount: number; hint?: string };
    };
  };

  it("lists every hit that fits and leaves out the lowest ranks of each query beyond the bound", async () => {
    const roomy = await searchOutput(["alpha", "beta"]);
    expect(roomy.results).toHaveLength(30);
    expect(roomy.diagnostics).toMatchObject({ omittedCount: 0 });
    expect(roomy.diagnostics.hint).toBeUndefined();

    const queries = ["alpha", "beta", "gamma", "delta"];
    const bound = searchCallCharsFor(30_000);
    const tight = await searchOutput(queries, bound);
    const perQuery = queries.map(
      (query) => tight.results.filter((result) => result.query === query).length,
    );
    expect(JSON.stringify(tight.results).length).toBeLessThanOrEqual(bound);
    expect(Math.min(...perQuery)).toBeGreaterThan(0);
    expect(Math.max(...perQuery) - Math.min(...perQuery)).toBeLessThanOrEqual(1);
    expect(tight.results.map(({ url }) => url)).toContain("https://delta.example.com/page-0");
    expect(tight.results.length + tight.diagnostics.omittedCount).toBe(60);
    expect(tight.diagnostics.hint).toContain(`${tight.diagnostics.omittedCount} more hits`);
  });
});

describe("parseWebSearchInput batching rules", () => {
  it("accepts a batch, deduplicates it, and rejects malformed batches", () => {
    expect(parseWebSearchInput({ queries: ["  a  b ", "a b", "c"] })).toMatchObject({
      ok: true,
      value: { queries: ["a b", "c"] },
    });
    expect(parseWebSearchInput({ queries: [] })).toMatchObject({
      ok: false,
      error: { code: "invalid-queries" },
    });
    expect(parseWebSearchInput({ queries: ["a", "b", "c", "d", "e"] })).toMatchObject({
      ok: false,
      error: { code: "invalid-queries" },
    });
    expect(parseWebSearchInput({ queries: ["a", ""] })).toMatchObject({
      ok: false,
      error: { code: "invalid-queries" },
    });
    expect(parseWebSearchInput({ queries: ["a", 7] })).toMatchObject({
      ok: false,
      error: { code: "invalid-queries" },
    });
  });

  it("rejects passing both query and queries, and enforces the per-query length cap", () => {
    expect(parseWebSearchInput({ query: "a", queries: ["b"] })).toMatchObject({
      ok: false,
      error: { code: "conflicting-query" },
    });
    expect(parseWebSearchInput({ queries: ["x".repeat(241)] })).toMatchObject({
      ok: false,
      error: { code: "query-too-long" },
    });
    for (const query of [7, null, "   "]) {
      expect(parseWebSearchInput({ query, queries: ["valid"] })).toMatchObject({
        ok: false,
        error: { code: "conflicting-query" },
      });
    }
    expect(parseWebSearchInput({ query: 7 })).toMatchObject({
      ok: false,
      error: { code: "invalid-query" },
    });
  });
});

describe("search_web malformed provider ranks", () => {
  it("drops non-finite and non-positive ranks", async () => {
    const provider: SearchProvider = {
      search: vi
        .fn()
        .mockResolvedValue([
          webResult("https://a.example.com/nan", Number.NaN),
          webResult("https://a.example.com/infinity", Number.POSITIVE_INFINITY),
          webResult("https://a.example.com/negative", -1),
        ]),
    };
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
    });

    const execution = await executeTool(tool, {
      id: "c",
      name: "search_web",
      arguments: { query: "q" },
    });

    expect(execution).toMatchObject({
      ok: true,
      value: { results: [], diagnostics: { invalidResultCount: 3 } },
    });
  });
});

describe("search_web cancellation and partial failures", () => {
  it("stops the batch on abort and reports cancellation as non-retryable", async () => {
    const controller = new AbortController();
    const provider: SearchProvider = {
      search: vi.fn(async () => {
        controller.abort();
        throw new Error("aborted");
      }),
    };
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
    });

    const execution = await executeTool(
      tool,
      { id: "c", name: "search_web", arguments: { queries: ["a", "b", "c"] } },
      { signal: controller.signal },
    );

    expect(provider.search).toHaveBeenCalledTimes(1);
    expect(execution).toEqual({
      ok: false,
      error: {
        code: "web-search-cancelled",
        message: "Web search was cancelled.",
        retryable: false,
      },
    });
  });

  it("warns that a partially failed batch leaves sub-questions unverified", async () => {
    const provider: SearchProvider = {
      search: vi.fn(async (query: string) => {
        if (query === "broken") throw new Error("network");
        return [webResult("https://a.example.com/ok", 1)];
      }),
    };
    const tool = new WebSearchResearchTool({
      provider,
      evidence: new ResearchEvidenceRegistry(),
    });

    const execution = await executeTool(tool, {
      id: "c",
      name: "search_web",
      arguments: { queries: ["fine", "broken"] },
    });

    expect(execution.ok).toBe(true);
    if (!execution.ok) return;
    const hint = (execution.value as { diagnostics: { hint?: string } }).diagnostics.hint ?? "";
    expect(hint).toMatch(/unverified rather than answered/i);
  });
});
