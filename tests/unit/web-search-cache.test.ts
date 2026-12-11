import type { SearchProviderResult } from "@application/ports";
import { WebSearchCache } from "@application/web";

function entry(url: string, extractedText?: string): SearchProviderResult {
  return {
    source: {
      id: `web:${url}`,
      kind: "web",
      title: "t",
      url,
      snippet: "s",
      retrievedAt: "2026-12-10T00:00:00Z",
      wasContentFetched: false,
    },
    ...(extractedText ? { extractedText } : {}),
    rank: 1,
    query: "q",
  };
}

describe("WebSearchCache", () => {
  it("expires an entry at its ttl and hands out copies that callers cannot change", () => {
    let now = 1_000;
    const cache = new WebSearchCache({ now: () => now });
    const stored = [entry("https://a.dev/")];
    cache.put("k", stored, 100);
    stored[0].source.title = "changed after put";

    const first = cache.get("k")!;
    expect(first[0].source.title).toBe("t");
    first[0].source.title = "changed after get";
    first.push(entry("https://b.dev/"));
    expect(cache.get("k")).toEqual([entry("https://a.dev/")]);

    now = 1_099;
    expect(cache.get("k")).toBeDefined();
    now = 1_100;
    expect(cache.get("k")).toBeUndefined();
  });

  it("evicts the least recently used entry by count and by characters", () => {
    const byCount = new WebSearchCache({ maxEntries: 2 });
    byCount.put("a", [entry("https://a.dev/")], 1_000);
    byCount.put("b", [entry("https://b.dev/")], 1_000);
    byCount.get("a");
    byCount.put("c", [entry("https://c.dev/")], 1_000);
    expect([byCount.get("a"), byCount.get("b"), byCount.get("c")].map(Boolean)).toEqual([
      true,
      false,
      true,
    ]);

    const rewritten = new WebSearchCache({ maxChars: 100 });
    rewritten.put("a", [entry("https://a.dev/", "x".repeat(20))], 1_000);
    rewritten.put("a", [entry("https://a.dev/", "x".repeat(20))], 1_000);
    rewritten.put("b", [entry("https://b.dev/", "x".repeat(20))], 1_000);
    expect([rewritten.get("a"), rewritten.get("b")].map(Boolean)).toEqual([true, true]);

    const byChars = new WebSearchCache({ maxChars: 100 });
    byChars.put("a", [entry("https://a.dev/", "x".repeat(20))], 1_000);
    byChars.put("b", [entry("https://b.dev/", "x".repeat(20))], 1_000);
    byChars.put("c", [entry("https://c.dev/", "x".repeat(20))], 1_000);
    byChars.put("huge", [entry("https://d.dev/", "x".repeat(500))], 1_000);
    expect(["a", "b", "c", "huge"].map((key) => Boolean(byChars.get(key)))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});
