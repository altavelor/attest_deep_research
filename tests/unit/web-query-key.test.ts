import { normalizeWebQuery, webQueryTokenKey, webSearchCacheKey } from "@core/web";

describe("web query keys", () => {
  it("reduces queries to their normal form and token key", () => {
    const table = [
      ["  Hong   Kong\tRe-Export ?! ", "hong kong re-export", "export hong kong re"],
      [
        '"Trade, re-export" Hong Kong.',
        '"trade, re-export" hong kong',
        "export hong kong re trade",
      ],
      ["Ｔｒａｄｅ ２０２４", "trade 2024", "2024 trade"],
      ["site:Example.com  foo foo", "site:example.com foo foo", "com example foo site"],
      ["C++ memory model", "c++ memory model", "+ c memory model"],
      ["C# memory model", "c# memory model", "# c memory model"],
      ["की का", "की का", "का की"],
      ["?!", "", ""],
    ];
    expect(table.map(([query]) => [normalizeWebQuery(query), webQueryTokenKey(query)])).toEqual(
      table.map(([, normal, tokenKey]) => [normal, tokenKey]),
    );
  });

  it("builds a cache key from the normal form and every request dimension", () => {
    const base = { sourceId: "brave", query: "Trade  Policy!", limit: 5 };
    const key = webSearchCacheKey(base);

    expect(key).toBe(webSearchCacheKey({ ...base, query: "trade policy" }));
    expect(key).toBe(webSearchCacheKey({ ...base, recency: undefined, fingerprint: "" }));
    const variants = [
      { sourceId: "exa" },
      { query: "trade policy 2" },
      { limit: 6 },
      { recency: "day" },
      { language: "en" },
      { fingerprint: "abc" },
    ];
    const keys = variants.map((variant) => webSearchCacheKey({ ...base, ...variant }));
    expect(new Set([key, ...keys]).size).toBe(variants.length + 1);

    const empty = { all: [], any: [], phrases: [], not: [], domains: [] };
    const structured = { ...empty, any: ["B", "a"], not: ["x", "y"], domains: ["imf.org"] };
    const withStructured = webSearchCacheKey({ ...base, structured });
    expect(withStructured).toBe(
      webSearchCacheKey({
        ...base,
        structured: { ...structured, any: ["a", "b", "A"], not: ["Y", "x"] },
      }),
    );
    const differing = [
      { ...structured, not: ["x"] },
      { ...structured, any: [], all: ["a", "b"] },
      { ...structured, domains: [] },
    ].map((variant) => webSearchCacheKey({ ...base, structured: variant }));
    expect(new Set([key, withStructured, ...differing]).size).toBe(differing.length + 2);
  });
});
