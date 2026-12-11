import {
  classifyWebQuery,
  DUCKDUCKGO_DESCRIPTOR,
  mergeRankedResults,
  selectWebSources,
  WEB_SOURCE_CATALOG,
  WebSourceActivation,
  findWebSourceDescriptor,
} from "@core/web";
import type { WebSourceSelectionDiagnostics } from "@core/diagnostics";
import { AttestError } from "@core/errors";
import { parseWebSearchInput } from "@application/research";
import { SearchProviderResult, WebSearchSource } from "@application/ports";
import {
  FetchFallbackChain,
  WEB_CACHE_FRESH_TTL_MS,
  WEB_CACHE_TTL_MS,
  WebQueryPlanner,
  WebRequestLedger,
  WebSearchCache,
  WebSourceHealthTracker,
} from "@application/web";
import { searchEachFacet } from "@application/web/BatchSearch";
import { settle } from "../support/async";
import { replyAfter, runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

function result(url: string, rank: number, query = "q"): SearchProviderResult {
  return {
    source: {
      id: `web:${url}`,
      kind: "web",
      title: url,
      url,
      snippet: "",
      retrievedAt: "2026-07-02T00:00:00Z",
      wasContentFetched: false,
    },
    rank,
    query,
  };
}

function fakeSource(
  id: string,
  results: SearchProviderResult[] | Error,
  activation: WebSourceActivation = "auto",
): WebSearchSource {
  const descriptor = findWebSourceDescriptor(id) ?? DUCKDUCKGO_DESCRIPTOR;
  return {
    descriptor: { ...descriptor, id },
    activation,
    search: () => (results instanceof Error ? Promise.reject(results) : Promise.resolve(results)),
  };
}

function slowSource(
  id: string,
  results: SearchProviderResult[],
  turns: number | "never",
  activation: WebSourceActivation = "auto",
  onAbort?: () => never,
): WebSearchSource {
  const descriptor = findWebSourceDescriptor(id) ?? DUCKDUCKGO_DESCRIPTOR;
  return {
    descriptor: { ...descriptor, id },
    activation,
    search: (_query, options) =>
      new Promise((resolve, reject) => {
        if (turns !== "never") {
          void settle(turns).then(() => resolve(results));
        }
        options?.signal?.addEventListener("abort", () => {
          try {
            onAbort?.();
            reject(new Error("aborted"));
          } catch (error) {
            reject(error);
          }
        });
      }),
  };
}

function catalogCandidates(activation: WebSourceActivation = "auto") {
  return WEB_SOURCE_CATALOG.map((descriptor) => ({ descriptor, activation }));
}

describe("classifyWebQuery", () => {
  it.each([
    ["recent arXiv paper on retrieval augmentation", "academic"],
    ["научные исследования сна", "academic"],
    ["TypeError: cannot read properties of undefined in typescript", "code"],
    ["ошибка при установке библиотеки", "code"],
    ["latest Obsidian release news", "news"],
    ["последние новости об ИИ", "news"],
    ["what is reciprocal rank fusion", "encyclopedic"],
    ["что такое эмбеддинг", "encyclopedic"],
    ["best hiking trails near Lisbon", "general"],
  ] as const)("%s → %s", (query, intent) => {
    expect(classifyWebQuery(query)).toBe(intent);
  });
});

describe("selectWebSources", () => {
  it("queries only serp and neural sources in instant mode", () => {
    const selection = selectWebSources(catalogCandidates(), { mode: "instant" });

    expect(selection.ordered.every((c) => ["serp", "neural"].includes(c.descriptor.category))).toBe(
      true,
    );
    expect(selection.ordered.some((c) => c.descriptor.id === "arxiv")).toBe(false);
    expect(selection.excluded.find((e) => e.sourceId === "arxiv")?.reason).toBe(
      "instant-specialized",
    );
  });

  it("does not narrow the instant pool when the caller supplies an intent", () => {
    const withIntent = selectWebSources(catalogCandidates(), {
      mode: "instant",
      intent: "academic",
    });
    const withoutIntent = selectWebSources(catalogCandidates(), { mode: "instant" });

    expect(withIntent.ordered.map((c) => c.descriptor.id)).toEqual(
      withoutIntent.ordered.map((c) => c.descriptor.id),
    );
    expect(withIntent.excluded.every((e) => e.reason !== "intent-mismatch")).toBe(true);
  });

  it("keeps an `always` source in instant mode regardless of its category", () => {
    const candidates = WEB_SOURCE_CATALOG.map((descriptor) => ({
      descriptor,
      activation: descriptor.id === "arxiv" ? ("always" as const) : ("auto" as const),
    }));
    const selection = selectWebSources(candidates, { mode: "instant" });

    expect(selection.ordered[0].descriptor.id).toBe("arxiv");
    expect(selection.excluded.some((e) => e.sourceId === "arxiv")).toBe(false);
  });

  it("drops the sources that carry no signal for the intent in thinking mode", () => {
    const all = catalogCandidates();
    const academic = selectWebSources(all, { mode: "thinking", intent: "academic" });

    const planned = academic.ordered.map((c) => c.descriptor.id);
    expect(planned).toContain("arxiv");
    expect(planned).toContain("duckduckgo");
    expect(planned).not.toContain("wikipedia");
    expect(planned).not.toContain("stackexchange");
    expect(planned).not.toContain("newsapi");
    expect(academic.ordered[0].descriptor.category).toBe("academic");
    expect(academic.excluded.find((e) => e.sourceId === "newsapi")?.reason).toBe("intent-mismatch");
  });

  it("keeps the encyclopedic pool down to the encyclopedia and the generalists", () => {
    const selection = selectWebSources(catalogCandidates(), {
      mode: "thinking",
      intent: "encyclopedic",
    });

    expect(selection.ordered[0].descriptor.id).toBe("wikipedia");
    expect(selection.ordered.map((c) => c.descriptor.id)).toEqual(
      expect.not.arrayContaining(["arxiv", "semantic-scholar", "github", "newsapi"]),
    );
    expect(selection.ordered.every((c) => c.descriptor.category !== "academic")).toBe(true);
  });

  it("orders sources by how much of the intent their tags cover", () => {
    const selection = selectWebSources(catalogCandidates(), { mode: "thinking", intent: "code" });

    const position = (id: string) => selection.ordered.findIndex((c) => c.descriptor.id === id);
    expect(position("stackexchange")).toBeGreaterThanOrEqual(0);
    expect(position("stackexchange")).toBeLessThan(position("github"));
    expect(position("github")).toBeLessThan(position("hackernews"));
  });

  it("does not add up a tag match and a category match for the same source", () => {
    const github = WEB_SOURCE_CATALOG.find((d) => d.id === "github")!;
    const selection = selectWebSources(
      [
        {
          descriptor: { ...github, id: "narrow-community", strengths: ["code", "qa"] },
          activation: "auto",
        },
        {
          descriptor: {
            ...github,
            id: "broad-outsider",
            category: "serp",
            strengths: ["code", "qa", "troubleshooting", "repositories"],
          },
          activation: "auto",
        },
      ],
      { mode: "thinking", intent: "code" },
    );

    expect(selection.ordered.map((c) => c.descriptor.id)).toEqual([
      "broad-outsider",
      "narrow-community",
    ]);
  });

  it("treats a generalist the same way under general and under a specialized intent", () => {
    const candidates = catalogCandidates();
    const general = selectWebSources(candidates, { mode: "thinking", intent: "general" });
    const academic = selectWebSources(candidates, { mode: "thinking", intent: "academic" });

    for (const id of ["duckduckgo", "exa", "tavily"]) {
      expect(general.ordered.some((c) => c.descriptor.id === id)).toBe(true);
      expect(academic.ordered.some((c) => c.descriptor.id === id)).toBe(true);
    }
    const rank = (selection: typeof general, id: string) =>
      selection.ordered.findIndex((c) => c.descriptor.id === id);
    expect(rank(general, "exa")).toBeLessThan(rank(general, "jina"));
    expect(rank(academic, "exa")).toBeLessThan(rank(academic, "jina"));
  });

  it("keeps wikipedia on a general query while dropping the specialists", () => {
    const planned = selectWebSources(catalogCandidates(), {
      mode: "thinking",
      intent: "general",
    }).ordered.map((c) => c.descriptor.id);

    expect(planned).toContain("wikipedia");
    expect(planned).toContain("duckduckgo");
    expect(planned).not.toContain("newsapi");
    expect(planned).not.toContain("arxiv");
  });

  it("plans every enabled source when no source qualifies for the intent", () => {
    const academicOnly = WEB_SOURCE_CATALOG.filter((d) => d.category === "academic").map(
      (descriptor) => ({ descriptor, activation: "auto" as const }),
    );
    const selection = selectWebSources(academicOnly, { mode: "thinking", intent: "news" });

    expect(selection.ordered).toHaveLength(academicOnly.length);
    expect(selection.excluded).toHaveLength(0);
  });

  it("does not filter by intent when the intent is unknown", () => {
    const all = catalogCandidates();
    const selection = selectWebSources(all, { mode: "thinking", language: "ru" });

    const searchable = all.filter((c) => c.descriptor.capabilities?.search !== false);
    expect(selection.ordered).toHaveLength(searchable.length);
    expect(selection.excluded.every((e) => e.reason !== "intent-mismatch")).toBe(true);
  });

  it("keeps an `always` source that carries no signal for the intent", () => {
    const candidates = WEB_SOURCE_CATALOG.map((descriptor) => ({
      descriptor,
      activation: descriptor.id === "arxiv" ? ("always" as const) : ("auto" as const),
    }));
    const selection = selectWebSources(candidates, { mode: "thinking", intent: "encyclopedic" });

    expect(selection.ordered[0].descriptor.id).toBe("arxiv");
    expect(selection.excluded.some((e) => e.sourceId === "arxiv")).toBe(false);
  });

  it("ranks an english-only source lower for a russian query but keeps it", () => {
    const candidates = catalogCandidates();
    const ru = selectWebSources(candidates, { mode: "thinking", intent: "code", language: "ru" });
    const en = selectWebSources(candidates, { mode: "thinking", intent: "code", language: "en" });

    const position = (selection: typeof ru, id: string) =>
      selection.ordered.findIndex((c) => c.descriptor.id === id);
    expect(position(ru, "github")).toBeGreaterThan(position(en, "github"));
    expect(position(ru, "github")).toBeGreaterThanOrEqual(0);
  });

  it("excludes only switched-off sources", () => {
    const selection = selectWebSources(catalogCandidates("off"), { mode: "thinking" });
    expect(selection.ordered).toHaveLength(0);
    expect(selection.excluded.every((e) => e.reason === "disabled")).toBe(true);
  });
});

describe("mergeRankedResults", () => {
  it("deduplicates by normalized URL and boosts cross-source agreement", () => {
    const merged = mergeRankedResults(
      [
        [result("https://a.dev/page/", 1), result("https://b.dev/", 2)],
        [result("https://A.dev/page", 1), result("https://c.dev/", 2)],
      ],
      (item) => item.source.url,
    );

    expect(merged.map((item) => item.source.url)).toEqual([
      "https://a.dev/page/",
      "https://b.dev/",
      "https://c.dev/",
    ]);
  });
});

describe("WebQueryPlanner", () => {
  it("keeps the first result's metadata and the longest text for a shared URL", async () => {
    const first = result("https://example.com/article/", 1);
    const duplicate = result("https://EXAMPLE.com:443/article/#section", 1);
    const extractedText = "The full article supplied by a search provider.";
    const planner = new WebQueryPlanner({
      registry: {
        enabledSources: () => [
          fakeSource("brave", [first]),
          fakeSource("exa", [{ ...duplicate, extractedText }]),
          fakeSource("tavily", [{ ...duplicate, extractedText: "An excerpt." }]),
        ],
      },
    });

    const results = await planner.search("article", { mode: "instant" });

    expect(results).toEqual([
      { ...first, source: { ...first.source, wasContentFetched: true }, extractedText },
    ]);
  });

  it("keeps ranking deduplication without transferring text across distinct or unsafe URLs", async () => {
    const pairs = [
      ["https://example.com/scheme", "http://example.com/scheme"],
      ["https://example.com/path/", "https://example.com/path"],
      ["https://example.com/credentials", "https://user@example.com/credentials"],
      ["https://user@example.com/kept", "https://example.com/kept"],
    ] as const;
    const first = pairs.map(([url], rank) => result(url, rank + 1));
    const later = pairs.map(([, url], rank) => ({
      ...result(url, rank + 1),
      extractedText: "Text for this particular address.",
    }));
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [fakeSource("brave", first), fakeSource("exa", later)] },
    });

    expect(await planner.search("article", { mode: "instant" })).toEqual(first);
  });

  it("queries every enabled source in thinking mode and merges with new ranks", async () => {
    const arxiv = fakeSource("arxiv", [result("https://arxiv.org/1", 1)]);
    const scholar = fakeSource("semantic-scholar", [
      result("https://s2.dev/1", 1),
      result("https://arxiv.org/1", 2),
    ]);
    const brave = fakeSource("brave", [result("https://brave.dev/", 1)]);
    const braveSearch = vi.spyOn(brave, "search");

    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [brave, arxiv, scholar] },
      cascade: false,
    });
    const results = await planner.search("arxiv paper on RAG", { intent: "academic" });

    expect(braveSearch).toHaveBeenCalled();
    expect(results.map((item) => item.source.url).slice(0, 2)).toEqual([
      "https://arxiv.org/1",
      "https://s2.dev/1",
    ]);
    expect(results.map((item) => item.rank)).toEqual([1, 2, 3]);
  });

  it("skips specialized sources in instant mode but keeps `always` ones", async () => {
    const arxiv = fakeSource("arxiv", [result("https://arxiv.org/1", 1)]);
    const wikipedia = fakeSource("wikipedia", [result("https://wiki.dev/1", 1)], "always");
    const brave = fakeSource("brave", [result("https://brave.dev/", 1)]);
    const arxivSearch = vi.spyOn(arxiv, "search");
    const wikiSearch = vi.spyOn(wikipedia, "search");
    const braveSearch = vi.spyOn(brave, "search");

    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [brave, arxiv, wikipedia] },
    });
    await planner.search("arxiv paper on retrieval augmentation", { mode: "instant" });

    expect(arxivSearch).not.toHaveBeenCalled();
    expect(wikiSearch).toHaveBeenCalled();
    expect(braveSearch).toHaveBeenCalled();
  });

  it("does not classify the query in instant mode", async () => {
    const classify = vi.fn();
    const planner = new WebQueryPlanner({
      registry: {
        enabledSources: () => [fakeSource("brave", [result("https://brave.dev/", 1)])],
      },
      intentClassifier: { classify },
    });

    await planner.search("arxiv paper on RAG", { mode: "instant" });
    expect(classify).not.toHaveBeenCalled();
  });

  it("uses the model classifier in thinking mode and degrades to the heuristic on failure", async () => {
    const arxiv = fakeSource("arxiv", [result("https://arxiv.org/1", 1)]);
    const brave = fakeSource("brave", [result("https://brave.dev/", 1)]);
    const traces: WebSourceSelectionDiagnostics[] = [];

    const modelPlanner = new WebQueryPlanner({
      registry: { enabledSources: () => [brave, arxiv] },
      intentClassifier: {
        classify: async () => ({ intent: "academic" as const, origin: "model" as const }),
      },
    });
    await modelPlanner.search("consciousness emergence", {
      onSourceSelection: (d) => traces.push(d),
    });

    expect(traces[0]).toMatchObject({ intent: "academic", intentOrigin: "model" });
    expect(traces[0].sources[0].sourceId).toBe("arxiv");

    const failingPlanner = new WebQueryPlanner({
      registry: { enabledSources: () => [brave, arxiv] },
      intentClassifier: {
        classify: async (query) => ({
          intent: classifyWebQuery(query),
          origin: "heuristic" as const,
          reason: "intent-classification-timeout",
        }),
      },
    });
    const fallbackTraces: WebSourceSelectionDiagnostics[] = [];
    await failingPlanner.search("arxiv paper on RAG", {
      onSourceSelection: (d) => fallbackTraces.push(d),
    });

    expect(fallbackTraces[0]).toMatchObject({
      intent: "academic",
      intentOrigin: "heuristic",
      intentReason: "intent-classification-timeout",
    });
  });

  it("returns what arrived before the deadline and marks the laggard", async () => {
    const fast = fakeSource("brave", [result("https://fast.dev/", 1)]);
    const slow = slowSource("duckduckgo", [result("https://slow.dev/", 1)], "never");
    const traces: WebSourceSelectionDiagnostics[] = [];

    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [fast, slow] },
    });
    const results = await runPastDeadline(25, () =>
      planner.search("query", { deadlineMs: 25, onSourceSelection: (d) => traces.push(d) }),
    );

    expect(results.map((item) => item.source.url)).toEqual(["https://fast.dev/"]);
    expect(traces[0].deadlineExceeded).toBe(true);
    expect(traces[0].sources.find((s) => s.sourceId === "duckduckgo")?.outcome).toBe(
      "deadline-exceeded",
    );
  });

  it("counts every issued source call, failed and abandoned ones included", async () => {
    const sources = [
      fakeSource("brave", [result("https://a.dev/", 1), result("https://b.dev/", 2)]),
      fakeSource("serper", [result("https://b.dev/", 1)]),
      fakeSource("tavily", new Error("boom")),
      fakeSource("exa", []),
      slowSource("duckduckgo", [], "never"),
    ];
    const traces: WebSourceSelectionDiagnostics[] = [];
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => sources } });

    await runPastDeadline(25, () =>
      planner.search("query", { deadlineMs: 25, onSourceSelection: (d) => traces.push(d) }),
    );

    expect(traces[0]).toMatchObject({ requests: 5, cached: 0, newResults: 2 });
    expect(traces[0].sources.map((entry) => entry.started)).toEqual([true, true, true, true, true]);
    expect(planner.requestTotals()).toEqual({
      searches: 1,
      requests: 5,
      failed: 2,
      cached: 0,
      uniqueUrls: 2,
      bySource: {
        brave: { requests: 1, failed: 0, cached: 0 },
        serper: { requests: 1, failed: 0, cached: 0 },
        tavily: { requests: 1, failed: 1, cached: 0 },
        exa: { requests: 1, failed: 0, cached: 0 },
        duckduckgo: { requests: 1, failed: 1, cached: 0 },
      },
    });
  });

  it("ignores a source that answers after the deadline race has ended", async () => {
    let release: () => void = () => {};
    const late: WebSearchSource = {
      ...fakeSource("brave", []),
      search: () =>
        new Promise((resolve) => {
          release = () => resolve([result("https://late.dev/", 1)]);
        }),
    };
    const traces: WebSourceSelectionDiagnostics[] = [];
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => [late] } });

    const results = await runPastDeadline(25, () =>
      planner.search("query", { deadlineMs: 25, onSourceSelection: (d) => traces.push(d) }),
    );
    release();
    await settle();

    expect(results).toEqual([]);
    expect(traces[0].sources[0]).toMatchObject({ outcome: "deadline-exceeded", started: true });
    expect(traces[0].sources[0].returnedResults).toBeUndefined();
    expect(planner.requestTotals()).toMatchObject({ requests: 1, failed: 1, uniqueUrls: 0 });
  });

  it("rolls a nested scope's requests up and reports only urls new to that scope", async () => {
    const source = fakeSource("brave", [result("https://a.dev/", 1), result("https://b.dev/", 2)]);
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => [source] } });
    const scope = planner.scoped();
    const child = scope.scoped?.();
    const traces: WebSourceSelectionDiagnostics[] = [];

    await child?.search("one", { limit: 1, onSourceSelection: (d) => traces.push(d) });
    await child?.search("two", { onSourceSelection: (d) => traces.push(d) });
    await planner.search("three", { onSourceSelection: (d) => traces.push(d) });

    expect(traces.map((trace) => trace.newResults)).toEqual([2, 0, 0]);
    expect(child?.requestTotals?.()).toMatchObject({ searches: 2, requests: 2, uniqueUrls: 2 });
    expect(scope.requestTotals?.()).toMatchObject({ searches: 2, requests: 2, uniqueUrls: 2 });
    expect(planner.requestTotals()).toMatchObject({ searches: 3, requests: 3, uniqueUrls: 2 });
  });

  it("aborts in-flight source searches when the caller cancels", async () => {
    const controller = new AbortController();
    let sawAbort = false;
    const inFlight: WebSearchSource = {
      descriptor: { ...DUCKDUCKGO_DESCRIPTOR },
      activation: "auto",
      search: (_query, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            sawAbort = true;
            reject(new Error("aborted"));
          });
          void settle(5).then(() => controller.abort());
        }),
    };
    const traces: WebSourceSelectionDiagnostics[] = [];
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => [inFlight] } });

    const results = await planner.search("query", {
      signal: controller.signal,
      deadlineMs: 10_000,
      onSourceSelection: (d) => traces.push(d),
    });

    expect(sawAbort).toBe(true);
    expect(results).toEqual([]);
    expect(traces[0].cancelled).toBe(true);
    expect(traces[0].deadlineExceeded).toBe(false);
  });

  it("reports an already-cancelled caller signal as cancelled, not as a missed deadline", async () => {
    const controller = new AbortController();
    const slow = slowSource("duckduckgo", [result("https://slow.dev/", 1)], "never");
    const traces: WebSourceSelectionDiagnostics[] = [];
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => [slow] } });

    controller.abort();
    const results = await planner.search("query", {
      signal: controller.signal,
      deadlineMs: 10_000,
      onSourceSelection: (d) => traces.push(d),
    });

    expect(results).toEqual([]);
    expect(traces[0].cancelled).toBe(true);
    expect(traces[0].deadlineExceeded).toBe(false);
    expect(traces[0].sources[0].outcome).toBe("cancelled");
  });

  it("merges deterministically regardless of which source answers first", async () => {
    const shared = result("https://shared.dev/", 2);
    const build = (firstIsFast: boolean) => {
      const a = slowSource("brave", [result("https://a.dev/", 1), shared], firstIsFast ? 1 : 30);
      const b = slowSource(
        "duckduckgo",
        [result("https://b.dev/", 1), shared],
        firstIsFast ? 30 : 1,
      );
      return new WebQueryPlanner({ registry: { enabledSources: () => [a, b] } });
    };

    const first = await build(true).search("query", { deadlineMs: 5_000 });
    const second = await build(false).search("query", { deadlineMs: 5_000 });
    const urls = (items: typeof first) => items.map((item) => item.source.url);

    expect(urls(first)).toEqual(urls(second));
    expect(urls(first)).toEqual(["https://shared.dev/", "https://a.dev/", "https://b.dev/"]);
  });

  it("separates the per-source limit from the post-merge limit", async () => {
    const seen: Array<number | undefined> = [];
    const source: WebSearchSource = {
      descriptor: { ...DUCKDUCKGO_DESCRIPTOR },
      activation: "auto",
      search: (_query, options) => {
        seen.push(options?.limit);
        return Promise.resolve([
          result("https://1.dev/", 1),
          result("https://2.dev/", 2),
          result("https://3.dev/", 3),
        ]);
      },
    };
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => [source] } });

    const results = await planner.search("query", { limit: 2, perSourceLimit: 10 });
    expect(seen).toEqual([10]);
    expect(results).toHaveLength(2);
  });

  it("caps how many sources are queried at once", async () => {
    let inFlight = 0;
    let peak = 0;
    const make = (id: string): WebSearchSource => ({
      descriptor: { ...DUCKDUCKGO_DESCRIPTOR, id },
      activation: "auto",
      search: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await settle(5);
        inFlight -= 1;
        return [result(`https://${id}.dev/`, 1)];
      },
    });
    const registry = { enabledSources: () => ["a", "b", "c", "d", "e", "f"].map(make) };

    await new WebQueryPlanner({ registry, cascade: false }).search("query", {
      maxConcurrentSources: 2,
      deadlineMs: 5_000,
    });
    expect(peak).toBeLessThanOrEqual(2);
    peak = 0;
    await new WebQueryPlanner({ registry }).search("query", {
      maxConcurrentSources: 1,
      deadlineMs: 5_000,
    });
    expect(peak).toBe(1);
  });

  it("reports the fate of every source in the selection trace", async () => {
    const unauthorized = new AttestError({
      code: "WEB_SEARCH_FAILED",
      message: "Brave rejected the credentials.",
      details: { sourceId: "brave", reason: "unauthorized" },
    });
    const brave = fakeSource("brave", unauthorized);
    const ddg = fakeSource("duckduckgo", [result("https://ok.dev/", 1)]);
    const off = fakeSource("serper", [result("https://off.dev/", 1)], "off");
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [brave, ddg, off] },
      cascade: false,
    });

    await planner.search("first");
    const traces: WebSourceSelectionDiagnostics[] = [];
    await planner.search("second", { onSourceSelection: (d) => traces.push(d) });

    expect(traces[0]).toMatchObject({ cancelled: false, deadlineExceeded: false });
    const byId = new Map(traces[0].sources.map((entry) => [entry.sourceId, entry]));
    expect(byId.get("brave")).toMatchObject({ outcome: "health-skipped", reason: "unauthorized" });
    expect(byId.get("serper")).toMatchObject({ outcome: "excluded" });
    expect(byId.get("duckduckgo")).toMatchObject({
      outcome: "queried",
      returnedResults: 1,
      promptResults: 1,
    });
  });

  it("traces the sources dropped for the intent and does not query them", async () => {
    const wikipedia = fakeSource("wikipedia", [result("https://wiki.dev/", 1)]);
    const arxiv = fakeSource("arxiv", [result("https://arxiv.org/1", 1)]);
    const arxivSearch = vi.spyOn(arxiv, "search");
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [wikipedia, arxiv] },
    });

    const traces: WebSourceSelectionDiagnostics[] = [];
    await planner.search("что такое нарзан", {
      intent: "encyclopedic",
      onSourceSelection: (d) => traces.push(d),
    });

    expect(arxivSearch).not.toHaveBeenCalled();
    const byId = new Map(traces[0].sources.map((entry) => [entry.sourceId, entry]));
    expect(byId.get("arxiv")).toMatchObject({
      outcome: "intent-filtered",
      reason: "no signal for intent: encyclopedic",
    });
    expect(byId.get("arxiv")).not.toHaveProperty("queryOrder");
    expect(byId.get("wikipedia")).toMatchObject({ outcome: "queried", queryOrder: 1 });
  });

  it("falls back to the sources dropped for the intent when every qualified one is suspended", async () => {
    const unauthorized = new AttestError({
      code: "WEB_SEARCH_FAILED",
      message: "Wikipedia rejected the credentials.",
      details: { sourceId: "wikipedia", reason: "unauthorized" },
    });
    const wikipedia = fakeSource("wikipedia", unauthorized);
    const arxiv = fakeSource("arxiv", [result("https://arxiv.org/1", 1)]);
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [wikipedia, arxiv] },
    });

    await planner.search("что такое нарзан", { intent: "encyclopedic" });
    const traces: WebSourceSelectionDiagnostics[] = [];
    const results = await planner.search("что такое нарзан", {
      intent: "encyclopedic",
      onSourceSelection: (d) => traces.push(d),
    });

    expect(results.map((item) => item.source.url)).toEqual(["https://arxiv.org/1"]);
    const reported = traces[0].sources.map((entry) => entry.sourceId);
    expect(reported).toHaveLength(new Set(reported).size);
    const byId = new Map(traces[0].sources.map((entry) => [entry.sourceId, entry]));
    expect(byId.get("wikipedia")).toMatchObject({ outcome: "health-skipped" });
    expect(byId.get("arxiv")).toMatchObject({ outcome: "queried", queryOrder: 1 });
  });

  it("queries the intent fallback by score rather than by registry order", async () => {
    const unauthorized = new AttestError({
      code: "WEB_SEARCH_FAILED",
      message: "Wikipedia rejected the credentials.",
      details: { sourceId: "wikipedia", reason: "unauthorized" },
    });
    const wikipedia = fakeSource("wikipedia", unauthorized);
    const arxiv = fakeSource("arxiv", []);
    const newsapi = fakeSource("newsapi", []);
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [wikipedia, arxiv, newsapi] },
    });

    await planner.search("что такое нарзан", { intent: "encyclopedic", language: "ru" });
    const traces: WebSourceSelectionDiagnostics[] = [];
    await planner.search("что такое нарзан", {
      intent: "encyclopedic",
      language: "ru",
      onSourceSelection: (d) => traces.push(d),
    });

    const byId = new Map(traces[0].sources.map((entry) => [entry.sourceId, entry]));
    expect(byId.get("newsapi")?.queryOrder).toBe(1);
    expect(byId.get("arxiv")?.queryOrder).toBe(2);
  });

  it("reports every source when the intent fallback finds nothing healthy either", async () => {
    const suspend = (sourceId: string) =>
      new AttestError({
        code: "WEB_SEARCH_FAILED",
        message: `${sourceId} rejected the credentials.`,
        details: { sourceId, reason: "unauthorized" },
      });
    const wikipedia = fakeSource("wikipedia", suspend("wikipedia"));
    const arxiv = fakeSource("arxiv", suspend("arxiv"));
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [wikipedia, arxiv] },
    });

    await planner.search("recent papers on nitrogen", { intent: "academic" });
    await planner.search("что такое нарзан", { intent: "encyclopedic" });
    const traces: WebSourceSelectionDiagnostics[] = [];
    const results = await planner.search("что такое нарзан", {
      intent: "encyclopedic",
      onSourceSelection: (d) => traces.push(d),
    });

    expect(results).toEqual([]);
    expect(traces[0].sources.map((entry) => entry.outcome)).toEqual([
      "health-skipped",
      "health-skipped",
    ]);
  });

  it("keeps results from healthy sources when one source fails", async () => {
    const failures: string[] = [];
    const planner = new WebQueryPlanner({
      registry: {
        enabledSources: () => [
          fakeSource("brave", new Error("boom")),
          fakeSource("duckduckgo", [result("https://ok.dev/", 1)]),
        ],
      },
      onSourceError: (sourceId) => failures.push(sourceId),
      cascade: false,
    });

    const results = await planner.search("anything at all");
    expect(results.map((item) => item.source.url)).toEqual(["https://ok.dev/"]);
    expect(failures).toEqual(["brave"]);
  });

  it("returns [] when no sources are enabled and applies the limit option", async () => {
    const empty = new WebQueryPlanner({ registry: { enabledSources: () => [] } });
    await expect(empty.search("query")).resolves.toEqual([]);

    const planner = new WebQueryPlanner({
      registry: {
        enabledSources: () => [
          fakeSource("duckduckgo", [result("https://1.dev/", 1), result("https://2.dev/", 2)]),
        ],
      },
    });
    const limited = await planner.search("query", { limit: 1 });
    expect(limited).toHaveLength(1);
  });

  it("uses the caller-supplied intent instead of classifying", async () => {
    const classify = vi.fn();
    const arxiv = fakeSource("arxiv", [result("https://arxiv.org/1", 1)]);
    const brave = fakeSource("brave", [result("https://brave.dev/1", 1)]);
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [brave, arxiv] },
      intentClassifier: { classify },
    });

    const results = await planner.search("consciousness emergence", { intent: "academic" });
    expect(classify).not.toHaveBeenCalled();
    expect(results[0].source.url).toBe("https://arxiv.org/1");
  });

  it("auto-suspends a source on unauthorized and skips it in later searches", async () => {
    const unauthorized = new AttestError({
      code: "WEB_SEARCH_FAILED",
      message: "Brave rejected the credentials.",
      details: { sourceId: "brave", reason: "unauthorized" },
    });
    const brave = fakeSource("brave", unauthorized);
    const braveSearch = vi.spyOn(brave, "search");
    const ddg = fakeSource("duckduckgo", [result("https://ok.dev/", 1)]);

    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [brave, ddg] },
    });

    await planner.search("first query");
    await planner.search("second query");
    expect(braveSearch).toHaveBeenCalledTimes(1);
  });

  it("suspends cooldown-limited sources only until the cooldown passes", async () => {
    for (const reason of ["rate-limited", "payment-required"] as const) {
      const failing = new AttestError({
        code: "WEB_SEARCH_FAILED",
        message: "Brave failed.",
        details: { sourceId: "brave", reason },
      });
      const brave = fakeSource("brave", failing);
      const braveSearch = vi.spyOn(brave, "search");
      const registry = { enabledSources: () => [brave] };

      let clock = 0;
      const planner =
        reason === "rate-limited"
          ? new WebQueryPlanner({ registry, rateLimitCooldownMs: 1_000, now: () => clock })
          : new WebQueryPlanner({
              registry,
              health: new WebSourceHealthTracker({
                paymentCooldownMs: 1_000,
                now: () => clock,
              }),
            });

      await planner.search("q1");
      const traces: WebSourceSelectionDiagnostics[] = [];
      await planner.search("q2", { onSourceSelection: (trace) => traces.push(trace) });
      expect(braveSearch, reason).toHaveBeenCalledTimes(1);
      expect(traces[0].sources, reason).toContainEqual(
        expect.objectContaining({ sourceId: "brave", outcome: "health-skipped", reason }),
      );

      clock = 1_500;
      await planner.search("q3");
      expect(braveSearch, reason).toHaveBeenCalledTimes(2);
    }
  });

  it("shares suspensions across planner instances via an external health tracker", async () => {
    const unauthorized = new AttestError({
      code: "WEB_SEARCH_FAILED",
      message: "Brave rejected the credentials.",
      details: { sourceId: "brave", reason: "unauthorized" },
    });
    const health = new WebSourceHealthTracker();
    const brave = fakeSource("brave", unauthorized);
    const braveSearch = vi.spyOn(brave, "search");
    const registry = { enabledSources: () => [brave] };

    await new WebQueryPlanner({ registry, health }).search("q1");

    await new WebQueryPlanner({ registry, health }).search("q2");
    expect(braveSearch).toHaveBeenCalledTimes(1);
    expect(health.getIssue("brave")).toMatchObject({ reason: "unauthorized" });

    health.reset("brave");
    expect(health.getIssue("brave")).toBeUndefined();
  });

  it("does not let a slow classifier outlive the web deadline", async () => {
    const source = fakeSource("duckduckgo", [result("https://ok.dev/", 1)]);
    const traces: WebSourceSelectionDiagnostics[] = [];
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [source] },
      intentClassifier: { classify: () => new Promise(() => {}) },
    });

    const results = await runPastDeadline(20, () =>
      planner.search("arxiv paper on RAG", {
        deadlineMs: 20,
        onSourceSelection: (d) => traces.push(d),
      }),
    );

    expect(traces[0].intentOrigin).toBe("heuristic");
    expect(traces[0].intentReason).toBe("web-deadline");
    expect(traces[0].intent).toBe("academic");
    expect(results.map((item) => item.source.url)).toEqual(["https://ok.dev/"]);
  });

  it("queries nothing when classification has already spent the whole deadline", async () => {
    const instant = fakeSource("duckduckgo", [result("https://instant.dev/", 1)]);
    const search = vi.spyOn(instant, "search");
    const traces: WebSourceSelectionDiagnostics[] = [];
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => [instant] } });

    const results = await planner.search("query", {
      deadlineMs: 0,
      onSourceSelection: (d) => traces.push(d),
    });

    expect(search).not.toHaveBeenCalled();
    expect(results).toEqual([]);
    expect(traces[0].deadlineExceeded).toBe(true);
    expect(traces[0].sources[0]).toMatchObject({ outcome: "deadline-exceeded", started: false });
    expect(traces[0].requests).toBe(0);
    expect(planner.requestTotals()).toMatchObject({ requests: 0, failed: 0 });
  });

  it("does not suspend a source that was only cut off by the deadline", async () => {
    const health = new WebSourceHealthTracker();
    const slow = slowSource("duckduckgo", [result("https://slow.dev/", 1)], "never", "auto", () => {
      // What HttpWebSearchSource actually throws when its request is aborted.
      throw new AttestError({
        code: "WEB_SEARCH_FAILED",
        message: "DuckDuckGo timed out.",
        details: { sourceId: "duckduckgo", reason: "timeout" },
      });
    });
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [slow] },
      health,
    });

    await runPastDeadline(20, () => planner.search("query", { deadlineMs: 20 }));

    expect(health.getIssue("duckduckgo")).toBeUndefined();
  });

  it("does not suspend a source when the caller cancels the turn", async () => {
    const controller = new AbortController();
    const health = new WebSourceHealthTracker();
    const slow = slowSource("duckduckgo", [result("https://slow.dev/", 1)], "never");
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [slow] },
      health,
    });

    const pending = planner.search("query", { signal: controller.signal, deadlineMs: 10_000 });
    controller.abort();
    await pending;

    expect(health.getIssue("duckduckgo")).toBeUndefined();
  });

  describe("with a search cache", () => {
    function cachedSource(results: SearchProviderResult[] | Error, fingerprint = { value: "" }) {
      const source = Object.assign(fakeSource("brave", results), {
        cacheFingerprint: () => fingerprint.value,
      });
      const search = vi.spyOn(source, "search");
      return { source, search, fingerprint };
    }
    const plannerFor = (
      source: WebSearchSource,
      cache: WebSearchCache,
      health?: WebSourceHealthTracker,
    ) => new WebQueryPlanner({ registry: { enabledSources: () => [source] }, cache, health });

    it("answers a repeated query of another planner from the cache without a request", async () => {
      const { source, search } = cachedSource([result("https://a.dev/", 1, "stale")]);
      const cache = new WebSearchCache();
      const health = new WebSourceHealthTracker();
      const reportSuccess = vi.spyOn(health, "reportSuccess");
      await plannerFor(source, cache, health).search("Trade policy");

      const traces: WebSourceSelectionDiagnostics[] = [];
      const second = plannerFor(source, cache, health);
      const results = await second.search(" trade  policy? ", {
        onSourceSelection: (trace) => traces.push(trace),
      });

      expect(search).toHaveBeenCalledTimes(1);
      expect(reportSuccess).toHaveBeenCalledTimes(1);
      expect(results.map((item) => [item.source.url, item.query])).toEqual([
        ["https://a.dev/", " trade  policy? "],
      ]);
      expect(traces[0]).toMatchObject({ requests: 0, cached: 1 });
      expect(traces[0].sources[0]).toMatchObject({
        outcome: "cached",
        started: false,
        durationMs: 0,
        returnedResults: 1,
        promptResults: 1,
      });
      expect(second.requestTotals()).toMatchObject({
        requests: 0,
        cached: 1,
        bySource: { brave: { requests: 0, failed: 0, cached: 1 } },
      });

      const structured = {
        all: ["trade policy"],
        any: [],
        phrases: [],
        not: ["wiki"],
        domains: [],
      };
      await second.search("Trade policy", { structured });
      expect(search).toHaveBeenCalledTimes(2);
      await second.search("Trade policy", { structured: { ...structured, not: ["Wiki"] } });
      expect(search).toHaveBeenCalledTimes(2);
    });

    it("expires an entry after thirty minutes, or five when the request has a recency", async () => {
      let now = 0;
      const { source, search } = cachedSource([result("https://a.dev/", 1)]);
      const cache = new WebSearchCache({ now: () => now });
      const planner = plannerFor(source, cache);
      const callsAfter = async (elapsedMs: number, options: { recency?: "day" }) => {
        now = 0;
        await planner.search(`probe ${elapsedMs} ${options.recency ?? "plain"}`, options);
        now = elapsedMs;
        search.mockClear();
        await planner.search(`probe ${elapsedMs} ${options.recency ?? "plain"}`, options);
        return search.mock.calls.length;
      };

      expect(await callsAfter(WEB_CACHE_FRESH_TTL_MS - 1, { recency: "day" })).toBe(0);
      expect(await callsAfter(WEB_CACHE_FRESH_TTL_MS, { recency: "day" })).toBe(1);
      expect(await callsAfter(WEB_CACHE_FRESH_TTL_MS, {})).toBe(0);
      expect(await callsAfter(WEB_CACHE_TTL_MS, {})).toBe(1);
    });

    it("queries again after a failure or an empty answer", async () => {
      const cache = new WebSearchCache();
      const failing = cachedSource(new Error("boom"));
      const empty = cachedSource([]);

      for (const { source, search } of [failing, empty]) {
        await plannerFor(source, cache).search("q");
        await plannerFor(source, cache).search("q");
        expect(search).toHaveBeenCalledTimes(2);
      }
    });

    it("keeps the source's results and health when the cache itself fails", async () => {
      const { source } = cachedSource([result("https://a.dev/", 1)]);
      const broken = {
        get: () => {
          throw new Error("get failed");
        },
        put: () => {
          throw new Error("put failed");
        },
      } as unknown as WebSearchCache;
      const health = new WebSourceHealthTracker();
      const reportFailure = vi.spyOn(health, "reportFailure");
      const traces: WebSourceSelectionDiagnostics[] = [];

      const results = await plannerFor(source, broken, health).search("q", {
        onSourceSelection: (trace) => traces.push(trace),
      });

      expect(results.map((item) => item.source.url)).toEqual(["https://a.dev/"]);
      expect(traces[0].sources[0]).toMatchObject({ outcome: "queried", returnedResults: 1 });
      expect(reportFailure).not.toHaveBeenCalled();

      const unkeyed = cachedSource([result("https://b.dev/", 1)]);
      unkeyed.source.cacheFingerprint = () => {
        throw new Error("fingerprint failed");
      };
      traces.length = 0;

      const unkeyedResults = await plannerFor(unkeyed.source, new WebSearchCache(), health).search(
        "q",
        { onSourceSelection: (trace) => traces.push(trace) },
      );

      expect(unkeyed.search).toHaveBeenCalledTimes(1);
      expect(unkeyedResults.map((item) => item.source.url)).toEqual(["https://b.dev/"]);
      expect(traces[0].sources[0]).toMatchObject({ outcome: "queried", returnedResults: 1 });
      expect(reportFailure).not.toHaveBeenCalled();
    });

    it("misses when the source fingerprint or the limit changes and never serves Instant", async () => {
      const { source, search, fingerprint } = cachedSource([result("https://a.dev/", 1)]);
      const planner = plannerFor(source, new WebSearchCache());
      const calls = async (query: string, options: Parameters<typeof planner.search>[1] = {}) => {
        search.mockClear();
        await planner.search(query, options);
        return search.mock.calls.length;
      };

      expect(await calls("q", { limit: 3 })).toBe(1);
      expect(await calls("q", { limit: 3 })).toBe(0);
      expect(await calls("q", { limit: 4 })).toBe(1);
      expect(await calls("q", { limit: 3, recency: "day" })).toBe(1);
      expect(await calls("q", { limit: 3, recency: "day" })).toBe(0);
      expect(await calls("q", { limit: 3, language: "ru" })).toBe(1);
      fingerprint.value = "rotated";
      expect(await calls("q", { limit: 3 })).toBe(1);
      expect(await calls("q", { limit: 3, mode: "instant" })).toBe(1);
      expect(await calls("instant only", { mode: "instant" })).toBe(1);
      expect(await calls("instant only", { mode: "instant" })).toBe(1);
      expect(await calls("instant only")).toBe(1);
    });
  });

  it("delegates page fetches and degrades gracefully without a delegate", async () => {
    const fetchPage = vi.fn().mockResolvedValue({ ok: true });
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [] },
      fetchDelegate: { search: () => Promise.resolve([]), fetchPage },
    });
    await planner.fetchPage("https://a.dev/");
    expect(fetchPage).toHaveBeenCalledWith("https://a.dev/", undefined);

    const bare = new WebQueryPlanner({ registry: { enabledSources: () => [] } });
    await expect(bare.fetchPage("https://a.dev/")).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-unavailable" },
    });
  });
});

describe("WebQueryPlanner cascade", () => {
  const CATEGORIES = {
    a: "serp",
    b: "serp",
    c: "neural",
    d: "neural",
    e: "encyclopedia",
  } as const;
  type Id = keyof typeof CATEGORIES;

  function urls(prefix: string, count: number): string[] {
    return Array.from({ length: count }, (_, index) => `https://${prefix}.dev/${index}`);
  }

  function cascadeFixture(answers: Partial<Record<Id, string[]>> = {}) {
    const asked: string[] = [];
    const traces: WebSourceSelectionDiagnostics[] = [];
    const sources = (Object.keys(CATEGORIES) as Id[]).map((id): WebSearchSource => ({
      descriptor: {
        ...DUCKDUCKGO_DESCRIPTOR,
        id,
        category: CATEGORIES[id],
        strengths: ["general"],
      },
      activation: "auto",
      search: async () => {
        asked.push(id);
        return (answers[id] ?? []).map((url, index) => result(url, index + 1));
      },
    }));
    const search = (planner: WebQueryPlanner, options: Parameters<WebQueryPlanner["search"]>[1]) =>
      planner.search("query", {
        intent: "general",
        onSourceSelection: (trace) => traces.push(trace),
        ...options,
      });
    const fates = (trace: WebSourceSelectionDiagnostics) =>
      trace.sources.map((entry) => [entry.sourceId, entry.wave, entry.outcome, entry.started]);
    return { asked, traces, sources, search, fates };
  }

  it("stops after the first wave of its stage once that wave, or its cache, yields the limit", async () => {
    const { asked, traces, sources, search, fates } = cascadeFixture({
      a: urls("a", 2),
      c: urls("c", 2),
    });
    const health = new WebSourceHealthTracker();
    health.reportFailure(
      "x",
      new AttestError({
        code: "WEB_SEARCH_FAILED",
        message: "X rejected the credentials.",
        details: { sourceId: "x", reason: "unauthorized" },
      }),
    );
    const suspended = { ...sources[0], descriptor: { ...sources[0].descriptor, id: "x" } };
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => [suspended, ...sources] },
      cache: new WebSearchCache(),
      health,
    });

    await search(planner, { limit: 4, perSourceLimit: 6 });
    await search(planner, { limit: 4, perSourceLimit: 6 });

    expect(asked).toEqual(["a", "c"]);
    expect(traces[0]).toMatchObject({ stage: "direct", waves: 1, requests: 2 });
    expect(fates(traces[0])).toEqual([
      ["x", undefined, "health-skipped", undefined],
      ["a", 1, "queried", true],
      ["b", 2, "not-needed", false],
      ["c", 1, "queried", true],
      ["d", 2, "not-needed", false],
      ["e", 3, "not-needed", false],
    ]);
    expect(traces[0].sources[2].reason).toBe("enough results from earlier sources");
    expect(traces[1]).toMatchObject({ waves: 1, requests: 0, cached: 2 });
    expect(planner.requestTotals()).toMatchObject({ requests: 2, cached: 2 });

    const seen = new WebRequestLedger();
    seen.noteUrls(urls("seen", 8));
    asked.length = 0;
    await search(planner, { limit: 2, meter: seen });
    expect(asked).toEqual(["a"]);
    expect(traces[2]).toMatchObject({ stage: "refine", waves: 1 });
    await search(planner, { limit: 3, meter: seen, stage: "direct" });
    expect(asked).toEqual(["a", "a", "c"]);
    expect(traces[3].stage).toBe("direct");
  });

  it("asks the next waves while the distinct results stay below the limit", async () => {
    const { asked, traces, sources, search } = cascadeFixture({
      a: ["https://one.dev/", "https://two.dev/"],
      b: ["https://four.dev/"],
      c: ["https://two.dev/", "https://three.dev/"],
      e: ["https://five.dev/"],
    });
    const registry = { enabledSources: () => sources };

    const waved = await search(new WebQueryPlanner({ registry }), { limit: 5 });

    expect(asked).toEqual(["a", "c", "b", "d", "e"]);
    expect(traces[0]).toMatchObject({ waves: 3, requests: 5 });
    expect(waved).toEqual(
      await search(new WebQueryPlanner({ registry, cascade: false }), { limit: 5 }),
    );
    asked.length = 0;
    await search(new WebQueryPlanner({ registry }), { perSourceLimit: 3 });
    expect(asked).toEqual(["a", "c"]);

    const later = cascadeFixture({ b: ["https://b.dev/"], c: ["https://c.dev/"] });
    const ordered = await later.search(
      new WebQueryPlanner({ registry: { enabledSources: () => later.sources } }),
      { limit: 5 },
    );
    expect(ordered.map((item) => item.source.url)).toEqual(["https://b.dev/", "https://c.dev/"]);
  });

  it("halves the time left for every wave but the last and skips a wave when none is left", async () => {
    const shared = cascadeFixture({ b: ["https://b.dev/"] });
    const hang = (): Promise<SearchProviderResult[]> => new Promise(() => {});
    let answerLate: (results: SearchProviderResult[]) => void = () => {};
    const answerB = shared.sources[1].search;
    shared.sources[0].search = () => new Promise((resolve) => (answerLate = resolve));
    shared.sources[1].search = async (query, options) => {
      answerLate([result("https://late.dev/", 1)]);
      await Promise.resolve();
      return answerB(query, options);
    };
    shared.sources[3].search = shared.sources[4].search = hang;
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => shared.sources } });

    const found = await runPastDeadline(100, () => shared.search(planner, { deadlineMs: 100 }));

    expect(found.map((item) => item.source.url)).toEqual(["https://b.dev/"]);
    expect(shared.traces[0]).toMatchObject({ waves: 3, deadlineExceeded: true });
    expect(shared.fates(shared.traces[0])).toEqual([
      ["a", 1, "deadline-exceeded", true],
      ["b", 2, "queried", true],
      ["c", 1, "queried", true],
      ["d", 2, "deadline-exceeded", true],
      ["e", 3, "deadline-exceeded", true],
    ]);
    expect(shared.traces[0].sources.map((entry) => entry.durationMs)).toEqual([50, 0, 0, 25, 25]);
    expect(shared.traces[0].sources[0].returnedResults).toBeUndefined();
    expect(planner.requestTotals()).toMatchObject({ requests: 5, failed: 3, uniqueUrls: 1 });

    await runPastDeadline(75, () => shared.search(planner, { deadlineMs: 100, limit: 1 }));
    expect(shared.traces[1]).toMatchObject({ waves: 2, deadlineExceeded: false });

    const spent = cascadeFixture();
    let clock = 0;
    spent.sources[0].search = async () => {
      clock = 25;
      return [];
    };
    const timed = new WebQueryPlanner({
      registry: { enabledSources: () => spent.sources },
      now: () => clock,
    });
    await spent.search(timed, { deadlineMs: 25 });
    expect(spent.asked).toEqual(["c"]);
    expect(spent.traces[0]).toMatchObject({ waves: 1, deadlineExceeded: true, cancelled: false });
    expect(spent.fates(spent.traces[0])[1]).toEqual(["b", 2, "deadline-exceeded", false]);

    const stopped = cascadeFixture();
    const caller = new AbortController();
    stopped.sources[0].search = async () => {
      caller.abort();
      return [];
    };
    await stopped.search(
      new WebQueryPlanner({ registry: { enabledSources: () => stopped.sources } }),
      { signal: caller.signal },
    );
    expect(stopped.traces[0]).toMatchObject({ cancelled: true, deadlineExceeded: false });
    expect(stopped.fates(stopped.traces[0])[1]).toEqual(["b", 2, "cancelled", false]);
  });

  it("asks every source in one wave in Instant mode and with the cascade switched off", async () => {
    const { asked, traces, sources, search } = cascadeFixture({ a: urls("a", 2) });
    const registry = { enabledSources: () => sources };

    await search(new WebQueryPlanner({ registry, cascade: false }), { limit: 2 });
    expect(asked).toEqual(["a", "b", "c", "d", "e"]);
    asked.length = 0;
    await search(new WebQueryPlanner({ registry }), { limit: 2, mode: "instant" });
    expect(asked).toEqual(["a", "b", "c", "d"]);
    expect(traces.map((trace) => [trace.stage, trace.waves])).toEqual([
      [undefined, 1],
      [undefined, 1],
    ]);
  });

  it("narrows the fan-out as the scope's requests rise or its budget is spent, and keeps siblings apart", async () => {
    const { asked, traces, sources, search, fates } = cascadeFixture({ a: urls("a", 1) });
    const registry = { enabledSources: () => sources };
    const used = (requests: number): WebRequestLedger => {
      const ledger = new WebRequestLedger();
      for (let index = 0; index < requests; index += 1) ledger.recordRequest("x", "queried");
      return ledger;
    };
    const askedWith = async (options: Parameters<typeof search>[1]) => {
      asked.length = 0;
      await search(new WebQueryPlanner({ registry }), { limit: 5, ...options });
      return [...asked];
    };

    expect(await askedWith({ meter: used(29) })).toEqual(["a", "c", "b", "d", "e"]);
    expect(await askedWith({ meter: used(30) })).toEqual(["a", "b", "c"]);
    expect(traces[1]).toMatchObject({ waves: 2 });
    expect(await askedWith({ meter: used(60) })).toEqual(["a"]);
    expect(await askedWith({ budgetSpent: true })).toEqual(["a"]);
    expect(traces[3]).toMatchObject({ waves: 1 });
    expect(fates(traces[3])).toEqual([
      ["a", 1, "queried", true],
      ["b", 2, "not-needed", false],
      ["c", 2, "not-needed", false],
      ["d", 3, "not-needed", false],
      ["e", 3, "not-needed", false],
    ]);
    expect(traces[3].sources[1].reason).toMatch(/web use of this task is high/);
    expect(await askedWith({ meter: used(3) })).toHaveLength(5);

    const withAlways = {
      enabledSources: () =>
        sources.map((source, index) =>
          index === 4 ? { ...source, activation: "always" as const } : source,
        ),
    };
    for (const [options, expected] of [
      [{ budgetSpent: true }, ["e"]],
      [{ meter: used(30) }, ["e", "a"]],
    ] as const) {
      asked.length = 0;
      await search(new WebQueryPlanner({ registry: withAlways }), { limit: 5, ...options });
      expect(asked).toEqual(expected);
    }

    const slow = cascadeFixture();
    slow.sources[0].search = () => replyAfter(70, [result("https://slow.dev/", 1)]);
    const found = await runPastDeadline(100, () =>
      slow.search(new WebQueryPlanner({ registry: { enabledSources: () => slow.sources } }), {
        deadlineMs: 100,
        budgetSpent: true,
      }),
    );
    expect(found.map((item) => item.source.url)).toEqual(["https://slow.dev/"]);
    expect(slow.fates(slow.traces[0])[0]).toEqual(["a", 1, "queried", true]);
    expect(slow.traces[0]).toMatchObject({ waves: 1, deadlineExceeded: false });

    const cached = new WebQueryPlanner({ registry, cache: new WebSearchCache() });
    await search(cached, { limit: 5 });
    asked.length = 0;
    await search(cached, { limit: 5, budgetSpent: true });
    expect(asked).toEqual([]);
    expect(traces.at(-1)).toMatchObject({ requests: 0, cached: 1 });
  });

  it("neither counts nor returns results that the host allow-list or a not term drops", async () => {
    const { asked, sources, search } = cascadeFixture({
      a: ["https://other.org/wiki", "https://other.org/tariffs"],
      b: ["https://example.com/one", "https://docs.example.com/two"],
    });
    const planner = new WebQueryPlanner({ registry: { enabledSources: () => sources } });

    const restricted = await search(planner, { limit: 2, allowedHosts: ["example.com"] });
    expect(asked).toEqual(["a", "c", "b", "d"]);
    expect(restricted.map((item) => [item.source.url, item.rank])).toEqual([
      ["https://example.com/one", 1],
      ["https://docs.example.com/two", 2],
    ]);
    expect(planner.requestTotals().uniqueUrls).toBe(4);
    asked.length = 0;
    const negated = await search(planner, {
      limit: 2,
      structured: { all: ["trade"], any: [], phrases: [], not: ["wiki"], domains: [] },
    });
    expect(asked).toEqual(["a", "c", "b", "d"]);
    expect(negated.map((item) => item.source.url)).toEqual([
      "https://example.com/one",
      "https://other.org/tariffs",
    ]);
  });
});

describe("WebQueryPlanner batch", () => {
  const FACETS = ["tariffs", "exports", "ports", "customs"].map((text) => ({ text }));
  const UNION = "customs exports ports tariffs";
  type Answer = (query: string) => string[] | Error | Promise<string[]>;

  function batchFixture(answers: Record<string, Answer>, mostAlternatives = FACETS.length) {
    const sent: Array<[string, string, number | undefined]> = [];
    const traces: WebSourceSelectionDiagnostics[] = [];
    const sources = Object.entries(answers).map(([id, answer]): WebSearchSource => ({
      descriptor: {
        ...findWebSourceDescriptor(id)!,
        strengths: ["general"],
        languages: undefined,
      },
      activation: "auto",
      keepsEveryAlternative: (options) => options.structured!.any.length <= mostAlternatives,
      search: async (query, options) => {
        sent.push([id, query, options?.limit]);
        const titles = await answer(query);
        if (titles instanceof Error) throw titles;
        return titles.map((title, index) => {
          const found = result(`https://${id}.dev/${title.replace(/ /g, "-")}`, index + 1, query);
          return { ...found, source: { ...found.source, title } };
        });
      },
    }));
    const planner = new WebQueryPlanner({
      registry: { enabledSources: () => sources },
      cache: new WebSearchCache(),
    });
    const options = {
      intent: "general" as const,
      onSourceSelection: (trace: WebSourceSelectionDiagnostics) => traces.push(trace),
    };
    const rows = (trace: WebSourceSelectionDiagnostics) =>
      trace.sources.map((row) => [row.sourceId, row.outcome, row.requests, row.returnedResults]);
    return { sent, traces, planner, options, rows };
  }

  const each: Answer = (query) => [`${query} report`, `${query} data`];

  it("sends one union to a source with OR and one request per facet to a source without", async () => {
    const { sent, traces, planner, options, rows } = batchFixture({
      openalex: () => ["Ports", "Tariffs", "Exports", "Customs", "Weather"],
      tavily: (query) => [`${query} news`],
    });
    const call = { ...options, limit: 2, perSourceLimit: 7 };

    const outcomes = await planner.searchBatch(FACETS, call);

    expect(sent).toEqual([
      ["openalex", UNION, 25],
      ["tavily", "tariffs", 7],
      ["tavily", "exports", 7],
      ["tavily", "ports", 7],
      ["tavily", "customs", 7],
    ]);
    expect(
      outcomes.map(({ query, failed, results }) => [
        query,
        failed,
        results.map((item) => [item.source.title, item.query, item.rank]),
      ]),
    ).toEqual(
      ["Tariffs", "Exports", "Ports", "Customs"].map((title) => {
        const facet = title.toLowerCase();
        return [
          facet,
          false,
          [
            [title, facet, 1],
            [`${facet} news`, facet, 2],
          ],
        ];
      }),
    );
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      query: "tariffs | exports | ports | customs",
      stage: "direct",
      waves: 1,
      requests: 5,
      cached: 0,
      newResults: 9,
    });
    expect(rows(traces[0])).toEqual([
      ["openalex", "queried", 1, 5],
      ["tavily", "queried", 4, 4],
    ]);
    expect(traces[0].sources.map((row) => row.promptResults)).toEqual([4, 4]);
    expect(planner.requestTotals()).toMatchObject({ searches: 4, requests: 5, uniqueUrls: 9 });

    const repeated = await planner.searchBatch([...FACETS].reverse(), {
      ...call,
      stage: "direct",
    });

    expect(sent).toHaveLength(5);
    expect(repeated.map(({ query, failed, results }) => [query, failed, results.length])).toEqual(
      [...FACETS].reverse().map(({ text }) => [text, false, 2]),
    );
    expect(traces[1]).toMatchObject({ requests: 0, cached: 5, waves: 1 });
    expect(rows(traces[1])).toEqual([
      ["openalex", "cached", 0, 5],
      ["tavily", "cached", 0, 4],
    ]);

    const narrow = batchFixture({ openalex: each }, 2);
    await narrow.planner.searchBatch(FACETS, narrow.options);
    expect(narrow.sent.map(([, query]) => query)).toEqual(["exports tariffs", "ports", "customs"]);

    const dated = batchFixture({ openalex: each });
    await dated.planner.searchBatch([FACETS[0], FACETS[1], { text: "ports today" }], {
      ...dated.options,
      perSourceLimit: 7,
    });
    expect(dated.sent).toEqual([
      ["openalex", "exports tariffs", 14],
      ["openalex", "ports today", 7],
    ]);
  });

  it("asks one source with a union when the budget is spent and skips the rest", async () => {
    const { sent, traces, planner, options, rows } = batchFixture({
      openalex: each,
      tavily: each,
      brave: each,
    });

    await planner.searchBatch(FACETS, { ...options, budgetSpent: true });

    expect(sent).toEqual([["openalex", UNION, 24]]);
    expect(traces[0]).toMatchObject({ waves: 1, requests: 1 });
    expect(rows(traces[0]).map(([id, outcome]) => `${id} ${outcome}`)).toEqual([
      "openalex queried",
      "tavily not-needed",
      "brave not-needed",
    ]);

    const hung = batchFixture({ openalex: () => new Promise<never>(() => {}), tavily: each });

    const late = await runPastDeadline(100, () =>
      hung.planner.searchBatch(FACETS, { ...hung.options, budgetSpent: true, deadlineMs: 100 }),
    );

    expect(late.map((outcome) => outcome.failed)).toEqual([true, true, true, true]);
    expect(hung.traces[0]).toMatchObject({ deadlineExceeded: true, requests: 1 });
  });

  it("asks the next wave only about the facets still short of results that pass their filters", async () => {
    const { sent, traces, planner, options, rows } = batchFixture({
      openalex: (query) =>
        query === "ports" ? ["ports spam"] : ["tariffs one", "tariffs two", "customs one"],
      tavily: (query) => (query === "customs" ? ["customs two"] : []),
      brave: each,
    });
    const ports = {
      text: "ports",
      structured: { all: ["ports"], any: [], phrases: [], not: ["spam"], domains: [] },
    };

    const outcomes = await planner.searchBatch([FACETS[0], ports, FACETS[3]], {
      ...options,
      limit: 2,
    });

    const asked = (source: string) =>
      sent.filter(([id]) => id === source).map(([, query]) => query);
    expect([asked("openalex"), asked("tavily"), asked("brave")]).toEqual([
      ["customs tariffs", "ports"],
      ["tariffs", "ports", "customs"],
      ["ports"],
    ]);
    expect(outcomes[1].results.map((item) => item.source.title)).toEqual([
      "ports report",
      "ports data",
    ]);
    expect(traces[0]).toMatchObject({ waves: 2, requests: 6 });
    expect(rows(traces[0])[2]).toEqual(["brave", "queried", 1, 2]);
  });

  it("fails only the facet that no request answered and stops asking a source that gets suspended", async () => {
    const partial = batchFixture({
      openalex: () => new Error("boom"),
      tavily: (query) => (query === "exports" ? new Error("no exports") : [`${query} news`]),
    });

    const outcomes = await partial.planner.searchBatch(FACETS, partial.options);

    expect(outcomes.map((outcome) => outcome.failed)).toEqual([false, true, false, false]);
    expect(partial.rows(partial.traces[0])).toEqual([
      ["openalex", "failed", 1, undefined],
      ["tavily", "queried", 4, 3],
    ]);
    expect(partial.traces[0].sources[1].reason).toBe("no exports");
    expect(partial.planner.requestTotals()).toMatchObject({ requests: 5, failed: 2 });

    const refused = batchFixture({
      openalex: () => new Error("boom"),
      tavily: () =>
        new AttestError({
          code: "WEB_SEARCH_FAILED",
          message: "Tavily rejected the credentials.",
          details: { sourceId: "tavily", reason: "unauthorized" },
        }),
    });

    const none = await refused.planner.searchBatch(FACETS, refused.options);

    expect(none.map((outcome) => outcome.failed)).toEqual([true, true, true, true]);
    expect(refused.sent.map(([id]) => id)).toEqual(["openalex", "tavily"]);
    expect(refused.rows(refused.traces[0])[1]).toEqual(["tavily", "failed", 1, undefined]);

    const hung = batchFixture({
      tavily: (query) => (query === "tariffs" ? ["tariffs news"] : new Promise<never>(() => {})),
    });

    const late = await runPastDeadline(400, () =>
      hung.planner.searchBatch(FACETS, { ...hung.options, deadlineMs: 100 }),
    );

    expect(late.map((outcome) => outcome.failed)).toEqual([false, true, true, true]);
    expect(hung.traces[0]).toMatchObject({ deadlineExceeded: true, requests: 2 });
    expect(hung.traces[0].sources[0]).toMatchObject({ outcome: "queried", durationMs: 400 });
    expect(hung.planner.requestTotals()).toMatchObject({ requests: 2, failed: 1 });

    const slow = batchFixture({ tavily: (query) => replyAfter(60, [`${query} news`]) });

    const inTurn = await runPastDeadline(240, () =>
      slow.planner.searchBatch(FACETS, { ...slow.options, deadlineMs: 100 }),
    );

    expect(inTurn.map((outcome) => [outcome.failed, outcome.results.length])).toEqual(
      FACETS.map(() => [false, 1]),
    );

    const warm = batchFixture({
      tavily: (query) => (query === "tariffs" ? new Promise<never>(() => {}) : [`${query} news`]),
    });
    await warm.planner.searchBatch(FACETS.slice(2), warm.options);

    const behind = await runPastDeadline(300, () =>
      warm.planner.searchBatch([FACETS[0], ...FACETS.slice(2)], {
        ...warm.options,
        stage: "direct",
        deadlineMs: 100,
      }),
    );

    expect(behind.map((outcome) => [outcome.failed, outcome.results.length])).toEqual([
      [true, 0],
      [false, 1],
      [false, 1],
    ]);
    expect(warm.traces[1]).toMatchObject({ requests: 1, cached: 2 });
    expect(warm.planner.requestTotals()).toMatchObject({ requests: 3, cached: 2 });

    const joined = batchFixture({ openalex: () => new Promise<never>(() => {}) });

    await runPastDeadline(100, () =>
      joined.planner.searchBatch(FACETS, { ...joined.options, deadlineMs: 100 }),
    );

    expect(joined.traces[0]).toMatchObject({ deadlineExceeded: true, requests: 1 });

    const stop = new AbortController();
    const stopped = batchFixture({
      tavily: (query) => {
        stop.abort();
        return [`${query} news`];
      },
    });

    await stopped.planner.searchBatch(FACETS, { ...stopped.options, signal: stop.signal });

    expect(stopped.sent).toHaveLength(1);
    expect(stopped.traces[0]).toMatchObject({ cancelled: true, deadlineExceeded: false });
    expect(stopped.planner.requestTotals()).toMatchObject({ requests: 1, failed: 0 });

    const sourceless = batchFixture({});

    await expect(sourceless.planner.searchBatch(FACETS, sourceless.options)).resolves.toEqual(
      FACETS.map(({ text }) => ({ query: text, results: [], failed: false })),
    );
  });

  it("searches facet by facet, all in one stage, when merging is off or there is one facet", async () => {
    const { sent, traces, planner, options } = batchFixture({ openalex: each, tavily: each });
    const seen = new WebRequestLedger();
    seen.noteUrls(Array.from({ length: 7 }, (_, index) => `https://seen.dev/${index}`));

    const outcomes = await planner.searchBatch(FACETS.slice(0, 2), {
      ...options,
      limit: 2,
      mergeFacets: false,
      meter: seen,
    });
    await planner.searchBatch([FACETS[2]], options);
    await planner.searchBatch(FACETS.slice(2), { ...options, mode: "instant" });

    expect(sent.map(([id, query]) => `${id} ${query}`)).toEqual([
      "openalex tariffs",
      "tavily tariffs",
      "openalex exports",
      "tavily exports",
      "openalex ports",
      "tavily ports",
      "tavily ports",
      "tavily customs",
    ]);
    expect(traces.map((trace) => [trace.query, trace.stage])).toEqual([
      ["tariffs", "direct"],
      ["exports", "direct"],
      ["ports", "direct"],
      ["ports", undefined],
      ["customs", undefined],
    ]);
    expect(outcomes.map(({ query, failed, results }) => [query, failed, results.length])).toEqual([
      ["tariffs", false, 2],
      ["exports", false, 2],
    ]);

    const stop = new AbortController();
    const asked: string[] = [];
    const separate = await searchEachFacet(
      {
        search: async (query) => {
          asked.push(query);
          if (query === "exports") throw new Error("boom");
          if (query === "ports") stop.abort();
          return [result(`https://${query}.dev/`, 1)];
        },
      },
      FACETS,
      { signal: stop.signal },
    );

    expect(asked).toEqual(["tariffs", "exports", "ports"]);
    expect(separate.map((outcome) => [outcome.failed, outcome.results.length])).toEqual([
      [false, 1],
      [true, 0],
      [false, 1],
      [true, 0],
    ]);
  });
});

describe("parseWebSearchInput", () => {
  it("accepts a valid category, rejects an invalid one, and keeps base validation", () => {
    expect(parseWebSearchInput({ query: "q", category: "academic" })).toMatchObject({
      ok: true,
      value: { query: "q", category: "academic" },
    });
    expect(parseWebSearchInput({ query: "q" })).toMatchObject({
      ok: true,
      value: { query: "q" },
    });
    expect(parseWebSearchInput({ query: "q", category: "nonsense" })).toMatchObject({
      ok: false,
      error: { code: "invalid-category" },
    });
    expect(parseWebSearchInput({ query: "q", bogus: 1 })).toMatchObject({
      ok: false,
      error: { code: "unknown-property" },
    });
  });
});

describe("FetchFallbackChain", () => {
  const okPage = (content: string) => ({
    ok: true as const,
    url: "https://a.dev/",
    finalUrl: "https://a.dev/",
    content,
    contentType: "text/html",
    bytes: content.length,
    truncated: false,
    redirects: [],
  });
  const failedPage = {
    ok: false as const,
    error: { code: "web-fetch-http", message: "HTTP 403", retryable: false },
  };

  it("accepts a truncated primary excerpt mentioning bot checks without touching fallbacks", async () => {
    const fallbackFetch = vi.fn();
    const excerpt = {
      ...okPage("The phrase checking your browser can appear in articles."),
      truncated: true,
    };
    const chain = new FetchFallbackChain({
      primary: { search: async () => [], fetchPage: async () => excerpt },
      fallbacks: [{ id: "jina", fetchPage: fallbackFetch }],
    });

    const page = await chain.fetchPage("https://a.dev/");
    expect(page).toEqual(excerpt);
    expect(fallbackFetch).not.toHaveBeenCalled();
  });

  it("gives each attempt what is left of the page's total budget and stops when none is left", async () => {
    let clock = 0;
    const timeouts: Array<number | undefined> = [];
    const spending = (ms: number) => async (_url: string, options?: { timeoutMs?: number }) => {
      timeouts.push(options?.timeoutMs);
      clock += ms;
      return failedPage;
    };
    const unreached = vi.fn();
    const chain = new FetchFallbackChain({
      primary: { search: async () => [], fetchPage: spending(8_000) },
      fallbacks: [
        { id: "jina", fetchPage: spending(4_000) },
        { id: "wayback", fetchPage: unreached },
      ],
      fallbackTimeoutMs: 15_000,
      now: () => clock,
    });

    await chain.fetchPage("https://a.dev/", { timeoutMs: 8_000, totalTimeoutMs: 12_000 });

    expect(timeouts).toEqual([8_000, 4_000]);
    expect(unreached).not.toHaveBeenCalled();
  });

  it("walks the chain after a primary rejection and returns the first success", async () => {
    const order: string[] = [];
    const onFallback = vi.fn((id: string) => order.push(`fallback:${id}`));
    const chain = new FetchFallbackChain({
      primary: {
        search: async () => [],
        fetchPage: async () => {
          order.push("primary");
          throw new Error("Untrusted transport error.");
        },
      },
      fallbacks: [
        {
          id: "jina",
          fetchPage: async () => {
            order.push("jina");
            return failedPage;
          },
        },
        {
          id: "wayback",
          fetchPage: async () => {
            order.push("wayback");
            return okPage("archived");
          },
        },
      ],
      onFallback,
    });

    const page = await chain.fetchPage("https://a.dev/");
    expect(page).toMatchObject({ ok: true, content: "archived" });
    expect(onFallback).toHaveBeenCalledWith("primary", {
      ok: false,
      error: { code: "web-fetch-network", message: "Page fetch failed.", retryable: true },
    });
    expect(order).toEqual(["primary", "fallback:primary", "jina", "fallback:jina", "wayback"]);
  });

  it("keeps the first HTTP failure and lists later failures in provider order", async () => {
    const siteFailure = {
      ok: false as const,
      error: {
        code: "web-fetch-http",
        message: "Page fetch returned HTTP 403.",
        retryable: false,
        details: { status: 403, requestId: "site" },
      },
    };
    const archiveFailure = {
      ok: false as const,
      error: {
        code: "web-fetch-http",
        message: "Fetch returned HTTP 502.",
        retryable: true,
        details: { status: 502 },
      },
    };
    const archive = { id: "wayback", fetchPage: async () => archiveFailure };
    const primary = { search: async () => [], fetchPage: async () => siteFailure };
    const chain = new FetchFallbackChain({ primary, fallbacks: [archive] });
    const fallbackOnly = new FetchFallbackChain({
      primary: { search: primary.search },
      fallbacks: [
        { id: "jina", fetchPage: async () => siteFailure },
        archive,
        {
          id: "reader",
          fetchPage: async () => {
            throw new Error("Untrusted transport error.");
          },
        },
      ],
    });
    const archived = { provider: "wayback", code: "web-fetch-http", status: 502 };

    await expect(chain.fetchPage("https://a.dev/")).resolves.toEqual({
      ok: false,
      error: {
        ...siteFailure.error,
        details: { ...siteFailure.error.details, fallbacks: [archived] },
      },
    });
    await expect(fallbackOnly.fetchPage("https://a.dev/")).resolves.toEqual({
      ok: false,
      error: {
        ...siteFailure.error,
        details: {
          ...siteFailure.error.details,
          fallbacks: [archived, { provider: "reader", code: "web-fetch-network" }],
        },
      },
    });
  });

  it("treats bot check pages as failures until a provider returns readable content", async () => {
    const challenge = "Подтвердите, что вы не робот.".padEnd(115, ".");
    const archiveFetch = vi
      .fn()
      .mockResolvedValueOnce(okPage("archived"))
      .mockResolvedValue(failedPage);
    const chain = new FetchFallbackChain({
      primary: { search: async () => [], fetchPage: async () => okPage(challenge) },
      fallbacks: [
        { id: "jina", fetchPage: async () => okPage("setting cookie...") },
        { id: "wayback", fetchPage: archiveFetch },
      ],
    });

    await expect(chain.fetchPage("https://a.dev/")).resolves.toMatchObject({
      ok: true,
      content: "archived",
    });
    await expect(chain.fetchPage("https://a.dev/")).resolves.toEqual({
      ok: false,
      error: {
        code: "web-fetch-blocked",
        message: "The site answered with a bot check instead of the page.",
        retryable: false,
        details: {
          fallbacks: [
            { provider: "jina", code: "web-fetch-blocked" },
            { provider: "wayback", code: "web-fetch-http" },
          ],
        },
      },
    });
  });

  it("returns cancellation and stops dispatching providers after caller abort", async () => {
    const caller = new AbortController();
    const primaryFetch = vi.fn().mockResolvedValue(failedPage);
    const laterFetch = vi.fn().mockResolvedValue(okPage("unneeded"));
    const chain = new FetchFallbackChain({
      primary: { search: async () => [], fetchPage: primaryFetch },
      fallbacks: [
        {
          id: "jina",
          fetchPage: async () => {
            caller.abort();
            return failedPage;
          },
        },
        { id: "wayback", fetchPage: laterFetch },
      ],
    });
    const cancelled = {
      ok: false,
      error: {
        code: "web-fetch-cancelled",
        message: "Page fetch was cancelled.",
        retryable: false,
      },
    };

    await expect(chain.fetchPage("https://a.dev/", { signal: caller.signal })).resolves.toEqual(
      cancelled,
    );
    await expect(chain.fetchPage("https://a.dev/", { signal: caller.signal })).resolves.toEqual(
      cancelled,
    );
    expect(primaryFetch).toHaveBeenCalledTimes(1);
    expect(laterFetch).not.toHaveBeenCalled();
  });

  it("caps only fallback timeouts and preserves the caller's other options", async () => {
    const primaryFetch = vi.fn().mockResolvedValue(failedPage);
    const fallbackFetch = vi.fn().mockResolvedValue(okPage("archived"));
    const chain = new FetchFallbackChain({
      primary: { search: async () => [], fetchPage: primaryFetch },
      fallbacks: [{ id: "wayback", fetchPage: fallbackFetch }],
      fallbackTimeoutMs: 15_000,
    });
    const url = "https://a.dev/";
    const options = { maxResponseBytes: 1_000 };

    for (const [requested, expected] of [
      [30_000, 15_000],
      [10_000, 10_000],
      [100.5, 100.5],
      [undefined, 15_000],
      [0, 15_000],
      [-1, 15_000],
      [NaN, 15_000],
      [Infinity, 15_000],
    ] as const) {
      const requestedOptions = { ...options, timeoutMs: requested };
      await chain.fetchPage(url, requestedOptions);
      expect(primaryFetch).toHaveBeenLastCalledWith(url, requestedOptions);
      expect(fallbackFetch).toHaveBeenLastCalledWith(url, { ...options, timeoutMs: expected });
    }
  });

  it("uses a fallback when the primary provider cannot fetch pages", async () => {
    const fallbackFetch = vi.fn().mockResolvedValue(okPage("fallback"));
    const chain = new FetchFallbackChain({
      primary: { search: async () => [] },
      fallbacks: [{ id: "jina", fetchPage: fallbackFetch }],
    });

    await expect(chain.fetchPage("https://a.dev/")).resolves.toMatchObject({
      ok: true,
      content: "fallback",
    });
    expect(fallbackFetch).toHaveBeenCalledWith("https://a.dev/", undefined);
  });

  it("reports an unavailable fetch when neither primary nor fallback can fetch pages", async () => {
    const chain = new FetchFallbackChain({ primary: { search: async () => [] }, fallbacks: [] });

    await expect(chain.fetchPage("https://a.dev/")).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-unavailable", retryable: false, details: { fallbacks: [] } },
    });
  });

  it("forwards metadata and document requests to the primary provider", async () => {
    const fetchMetadata = vi.fn().mockResolvedValue({
      ok: true,
      url: "https://a.dev/",
      finalUrl: "https://a.dev/",
      metadata: { title: "A page" },
    });
    const fetchDocument = vi.fn().mockResolvedValue({
      ok: true,
      url: "https://a.dev/file.pdf",
      finalUrl: "https://a.dev/file.pdf",
      data: new Uint8Array([1]),
      contentType: "application/pdf",
      bytes: 1,
      redirects: [],
    });
    const chain = new FetchFallbackChain({
      primary: { search: async () => [], fetchMetadata, fetchDocument },
      fallbacks: [],
    });
    const options = { timeoutMs: 250 };

    await expect(chain.fetchMetadata("https://a.dev/", options)).resolves.toMatchObject({
      ok: true,
      metadata: { title: "A page" },
    });
    await expect(chain.fetchDocument("https://a.dev/file.pdf", options)).resolves.toMatchObject({
      ok: true,
      contentType: "application/pdf",
    });
    expect(fetchMetadata).toHaveBeenCalledWith("https://a.dev/", options);
    expect(fetchDocument).toHaveBeenCalledWith("https://a.dev/file.pdf", options);
  });

  it("returns the same unavailable error for unsupported metadata and document requests", async () => {
    const chain = new FetchFallbackChain({ primary: { search: async () => [] }, fallbacks: [] });

    await expect(chain.fetchMetadata("https://a.dev/")).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-unavailable", retryable: false },
    });
    await expect(chain.fetchDocument("https://a.dev/file.pdf")).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-unavailable", retryable: false },
    });
  });
});
