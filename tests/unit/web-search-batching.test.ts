import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { WebSearchResearchTool } from "@adapters/research-tools/web/WebSearchResearchTool";
import { executeTool } from "@core/agent";
import { parseWebSearchInput } from "@application/research";
import { SearchProvider } from "@application/ports";
import type { WebSourceSelectionDiagnostics } from "@core/diagnostics";
import { scopeSearchProvider, WebRequestLedger } from "@application/web";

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

const selection: WebSourceSelectionDiagnostics = {
  mode: "thinking",
  deadlineMs: 0,
  perSourceLimit: 0,
  deadlineExceeded: false,
  cancelled: false,
  sources: [],
};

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

describe("search_web with a spent search budget", () => {
  it("hands the flag to a batch through a scoped provider and to one-by-one searches, and marks the output", async () => {
    const searchBatch = vi.fn<NonNullable<SearchProvider["searchBatch"]>>(async (queries) =>
      queries.map(({ text }) => ({
        query: text,
        failed: false,
        results: [webResult(`https://a.example.com/${text}`, 1)],
      })),
    );
    const search = vi.fn<SearchProvider["search"]>(async () => [
      webResult("https://b.example.com/one", 1),
    ]);
    const run = (provider: SearchProvider, queries: string[], searchBudgetSpent?: boolean) =>
      executeTool(
        new WebSearchResearchTool({ provider, evidence: new ResearchEvidenceRegistry() }),
        { id: "c", name: "search_web", arguments: { queries } },
        { searchBudgetSpent },
      );
    const scoped = scopeSearchProvider({ search, searchBatch }, new WebRequestLedger());

    const batched = await run(scoped, ["one", "two"], true);
    const looped = await run({ search }, ["one", "two"], true);
    const full = await run(scoped, ["one", "two"]);

    expect(searchBatch.mock.calls.map(([, options]) => options?.budgetSpent)).toEqual([
      true,
      undefined,
    ]);
    expect(search.mock.calls.map(([, options]) => options?.budgetSpent)).toEqual([true, true]);
    for (const execution of [batched, looped]) {
      expect(execution).toMatchObject({
        ok: true,
        value: {
          diagnostics: { degraded: true, hint: expect.stringMatching(/search budget.*spent/i) },
        },
      });
    }
    expect(full).toMatchObject({ ok: true, value: { diagnostics: { resultCount: 2 } } });
    expect((full as { value: { diagnostics: object } }).value.diagnostics).not.toHaveProperty(
      "degraded",
    );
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
  const slug = "страница".repeat(5);
  const page = encodeURIComponent(slug);
  const urlsOf = (query: string, oversizedFirst: boolean) =>
    Array.from({ length: 15 }, (_, index) =>
      oversizedFirst && index === 0
        ? `https://${query}.example.com/${"x".repeat(20_000)}`
        : `https://${query}.example.com/${slug}-${index}`,
    );
  const searchOutput = async (queries: string[], maxCallChars?: number, oversized?: string) => {
    const provider = providerFor(
      Object.fromEntries(queries.map((query) => [query, urlsOf(query, query === oversized)])),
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
  const pageIndex = (url: string) => Number(url.slice(url.lastIndexOf("-") + 1));

  it("lists every hit that fits and leaves out the lowest ranks of each query beyond the bound", async () => {
    const roomy = await searchOutput(["alpha", "beta"]);
    expect(roomy.results).toHaveLength(30);
    expect(roomy.diagnostics).toMatchObject({ omittedCount: 0 });
    expect(roomy.diagnostics.hint).toBeUndefined();

    const queries = ["alpha", "beta", "gamma", "delta"];
    const tight = await searchOutput(queries, 7_500);
    const perQuery = queries.map(
      (query) => tight.results.filter((result) => result.query === query).length,
    );
    for (const bound of [7_000, 7_100, 7_200, 7_300, 7_400, 7_500]) {
      const bounded = await searchOutput(queries, bound);
      expect(JSON.stringify(bounded.results).length).toBeLessThanOrEqual(bound);
    }
    expect(Math.min(...perQuery)).toBeGreaterThan(0);
    expect(Math.max(...perQuery) - Math.min(...perQuery)).toBeLessThanOrEqual(1);
    expect(tight.results.map(({ url }) => url)).toContain(`https://delta.example.com/${page}-0`);
    expect(tight.results.map(({ query, url }) => [queries.indexOf(query), pageIndex(url)])).toEqual(
      tight.results
        .map(({ query, url }) => [queries.indexOf(query), pageIndex(url)])
        .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!),
    );
    expect(tight.results.length + tight.diagnostics.omittedCount).toBe(60);
    expect(tight.diagnostics.hint).toContain(`${tight.diagnostics.omittedCount} more hits`);

    const outlier = await searchOutput(["alpha", "beta"], 7_500, "alpha");
    expect(outlier.results.map(({ url }) => url)).toContain(`https://beta.example.com/${page}-0`);
    expect(outlier.results.map(({ url }) => url)).toContain(`https://alpha.example.com/${page}-1`);
    expect(outlier.results.length + outlier.diagnostics.omittedCount).toBe(30);
    expect(outlier.results.some(({ url }) => url.includes("xxxx"))).toBe(false);
  });
});

describe("parseWebSearchInput batching rules", () => {
  it("accepts a batch, deduplicates it, and rejects malformed batches", () => {
    expect(
      parseWebSearchInput({
        queries: [
          "  Hong Kong re-export trade ",
          "trade re-export, Hong Kong",
          "hong kong re-exports",
        ],
      }),
    ).toMatchObject({
      ok: true,
      value: { queries: ["Hong Kong re-export trade", "hong kong re-exports"] },
    });
    expect(
      parseWebSearchInput({ queries: ["C++ memory model", "C# memory model", "★", "♥"] }),
    ).toMatchObject({
      ok: true,
      value: { queries: ["C++ memory model", "C# memory model", "★", "♥"] },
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

  it("enforces the per-query length cap", () => {
    expect(parseWebSearchInput({ queries: ["x".repeat(241)] })).toMatchObject({
      ok: false,
      error: { code: "query-too-long", message: "Query must not exceed 240 characters." },
    });
    expect(
      parseWebSearchInput({ queries: [{ all: ["x".repeat(200)], not: ["y".repeat(41)] }] }),
    ).toMatchObject({ ok: false, error: { code: "query-too-long" } });
    expect(
      parseWebSearchInput({ queries: [{ all: ["x".repeat(200)], not: ["y".repeat(40)] }] }),
    ).toMatchObject({ ok: true });
    expect(parseWebSearchInput({ queries: [{ all: ["㎏".repeat(121)] }] })).toMatchObject({
      ok: false,
      error: { code: "query-too-long" },
    });
    expect(parseWebSearchInput({ query: 7 })).toMatchObject({
      ok: false,
      error: { code: "invalid-query" },
    });
  });

  it("searches by queries when a call also carries query, and by query when the batch is unusable", () => {
    for (const query of ["a", 7, null, "   ", "x".repeat(241)]) {
      expect(parseWebSearchInput({ query, queries: ["b"] })).toMatchObject({
        ok: true,
        value: { queries: ["b"] },
      });
    }
    for (const queries of [[], null, [""]]) {
      expect(parseWebSearchInput({ query: "a", queries })).toMatchObject({
        ok: true,
        value: { query: "a", queries: ["a"] },
      });
    }
    expect(parseWebSearchInput({ query: " ", queries: [] })).toMatchObject({
      ok: false,
      error: { code: "invalid-queries" },
    });
  });
});

describe("parseWebSearchInput structured queries", () => {
  const failure = (queries: unknown[]) => {
    const parsed = parseWebSearchInput({ queries });
    return parsed.ok ? undefined : [parsed.error.code, parsed.error.message];
  };

  it("rejects a malformed query object with a code and message of its own", () => {
    const nine = Array.from({ length: 9 }, (_, index) => `t${index}`);
    const six = Array.from({ length: 6 }, (_, index) => `h${index}.com`);
    const eight = nine.slice(0, 8);
    expect(failure([{ any: nine }])).toEqual([
      "query-too-many-terms",
      "Each of all, any, phrases and not takes at most 8 terms.",
    ]);
    expect(failure([{ all: ["a"], domains: six }])).toEqual([
      "query-too-many-domains",
      "domains takes at most 5 hosts.",
    ]);
    expect(failure([{ all: eight, domains: six.slice(0, 5) }])).toBeUndefined();
    expect(failure([{ all: ["a"], filter: ["b"] }])).toEqual([
      "query-unknown-field",
      "A query object accepts only all, any, phrases, not and domains.",
    ]);
    expect(failure([JSON.parse('{"all":["a"],"__proto__":{"all":["b"]}}')])?.[0]).toBe(
      "query-unknown-field",
    );
    expect(failure([{ not: ["wiki"], domains: ["imf.org"] }, { all: ["***", "()"] }])).toEqual([
      "missing-query",
      "A query object needs at least one term in all, any or phrases.",
    ]);
    for (const bad of [{ all: "a" }, { all: [7] }, ["a"], null, 7]) {
      expect(failure([bad])?.[0]).toBe("invalid-queries");
    }
    expect(parseWebSearchInput({ query: { all: ["a"] } })).toMatchObject({
      ok: false,
      error: { code: "invalid-query" },
    });
  });

  it("keeps string items plain, aligns structured items and tells queries apart by not, domains and all versus any", () => {
    expect(parseWebSearchInput({ queries: ["plain one", "plain two"] })).not.toHaveProperty(
      "value.structured",
    );

    const parsed = parseWebSearchInput({
      queries: [
        "C++ memory model",
        {
          any: ["tariff exports china", "hong kong re-export"],
          not: ["wiki"],
          domains: ["imf.org"],
        },
        {
          any: ["hong kong re-export", "tariff exports china"],
          not: ["Wiki"],
          domains: ["imf.org"],
        },
        {
          any: ["tariff exports china", "hong kong re-export"],
          not: ["blog"],
          domains: ["imf.org"],
        },
      ],
    });

    expect(parsed).toMatchObject({
      ok: true,
      value: {
        queries: [
          "C++ memory model",
          "tariff exports china hong kong re-export site:imf.org",
          "tariff exports china hong kong re-export site:imf.org",
        ],
        structured: [
          undefined,
          { any: ["tariff exports china", "hong kong re-export"], not: ["wiki"] },
          { not: ["blog"], domains: ["imf.org"] },
        ],
      },
    });
    expect(parsed.ok && parsed.value.structured).toHaveLength(3);

    expect(
      parseWebSearchInput({ queries: [{ all: ["a", "b"] }, { any: ["a", "b"] }, "a b"] }),
    ).toMatchObject({
      ok: true,
      value: { queries: ["a b", "a b"], structured: [{ all: ["a", "b"] }, { any: ["a", "b"] }] },
    });

    const pairs: Array<[unknown, unknown, number]> = [
      [{ any: ["a b", "c"] }, { any: ["a", "b c"] }, 2],
      [{ any: ["a", "b"] }, { any: ["c", "d"] }, 2],
      [{ all: ["a"], any: ["b"] }, { all: ["a b"], any: ["b"] }, 2],
      [{ all: ["q"], domains: ["a.com"] }, { all: ["q"], domains: ["b.com"] }, 2],
      [{ any: ["a", "b"] }, { any: ["b", "a"] }, 1],
      [{ all: ["q"], not: ["x", "y"] }, { all: ["q"], not: ["y", "x"] }, 1],
      [{ all: ["q"], domains: ["a.com", "b.com"] }, { all: ["q"], domains: ["b.com", "a.com"] }, 1],
    ];
    expect(
      pairs.map(([first, second]) => {
        const parsed = parseWebSearchInput({ queries: [first, second] });
        return parsed.ok ? parsed.value.queries.length : 0;
      }),
    ).toEqual(pairs.map(([, , count]) => count));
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

  it("prefers one batch call and warns that its failed queries leave sub-questions unverified", async () => {
    const searchBatch = vi.fn<NonNullable<SearchProvider["searchBatch"]>>(
      async (queries, options) => {
        options?.onSourceSelection?.({ ...selection, query: "fine | broken" });
        return queries.map(({ text }) => ({
          query: text,
          failed: text.startsWith("broken"),
          results: text.startsWith("broken") ? [] : [webResult(`https://a.example.com/${text}`, 1)],
        }));
      },
    );
    const search = vi.fn();
    const traced: Array<string | undefined> = [];
    const tool = new WebSearchResearchTool({
      provider: {
        search,
        searchBatch,
        requestTotals: () => ({
          searches: 0,
          requests: 0,
          failed: 0,
          cached: 0,
          uniqueUrls: 0,
          bySource: {},
        }),
      },
      evidence: new ResearchEvidenceRegistry(),
      onSourceSelection: ({ query }) => traced.push(query),
    });
    const run = (queries: unknown[]) =>
      executeTool(tool, { id: "c", name: "search_web", arguments: { queries } });

    const execution = await run(["fine", { all: ["broken"] }]);

    expect(search).not.toHaveBeenCalled();
    expect(searchBatch).toHaveBeenCalledTimes(1);
    expect(searchBatch.mock.calls[0][0]).toEqual([
      { text: "fine" },
      {
        text: "broken",
        structured: { all: ["broken"], any: [], phrases: [], not: [], domains: [] },
      },
    ]);
    expect(searchBatch.mock.calls[0][1]).toMatchObject({ limit: 5, stage: "direct" });
    expect(traced).toEqual(["fine | broken"]);
    expect(execution).toMatchObject({
      ok: true,
      value: {
        results: [{ url: "https://a.example.com/fine", query: "fine" }],
        diagnostics: {
          failedQueryCount: 1,
          hint: expect.stringMatching(/unverified rather than answered/i),
        },
      },
    });
    await expect(run(["broken"])).resolves.toMatchObject({
      ok: false,
      error: { code: "web-search-failed" },
    });
    searchBatch.mockRejectedValueOnce(new Error("network"));
    await expect(run(["fine", "other"])).resolves.toMatchObject({
      ok: false,
      error: { code: "web-search-failed" },
    });
    searchBatch.mockResolvedValueOnce([]);
    await expect(run(["fine"])).resolves.toMatchObject({
      ok: false,
      error: { code: "web-search-invalid-response" },
    });
  });
});
