import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { InMemoryPageCacheStore } from "@adapters/research-tools/web/InMemoryPageCacheStore";
import { ReadPageRangeTool } from "@adapters/research-tools/web/PageSearchTools";
import { WebFetchResearchTool } from "@adapters/research-tools/web/WebFetchResearchTool";
import { WebFetchUrlTool } from "@adapters/research-tools/web/WebFetchUrlTool";
import {
  EXTRACTION_UNAVAILABLE_HINT,
  extractForTask,
} from "@adapters/research-tools/web/extractForTask";
import type { PageExtractor, SearchProvider } from "@application/ports";
import { executeTool } from "@core/agent";
import { settle } from "../support/async";
import { deferred } from "../support/subAgentSessions";
import { replyAfter, runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const sentences = Array.from({ length: 6 }, (_, index) => `Fact number ${index} is stated here.`);
const largePage = `# Report\n${sentences.join("\n\n")}\n\n${"filler words ".repeat(1_000)}`;
const smallPage = "The  quoted\nfigure was 42 percent last year.";

function providerOf(pages: Record<string, string>): SearchProvider {
  return {
    search: vi.fn(),
    fetchPage: vi.fn(async (url: string) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: pages[new URL(url).pathname]!,
      contentType: "text/html",
      bytes: 1,
      truncated: false,
      redirects: [],
    })),
  };
}

function registered(evidence: ResearchEvidenceRegistry, path: string) {
  return evidence.registerWebResult(
    { url: `https://example.com${path}`, title: path, snippet: "s", rank: 1 },
    { callId: "search", query: "q" },
  );
}

describe("fetching by task", () => {
  it("returns only verbatim extracts that fit the shared limit, keeps the page readable and records the extracts as read text", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const pageCache = new InMemoryPageCacheStore().createChat().openRun();
    const large = registered(evidence, "/large");
    const small = registered(evidence, "/small");
    const asked: { task: string; text: string }[] = [];
    const pageExtractor: PageExtractor = {
      extract: async ({ task, text }) => {
        asked.push({ task, text });
        return text === smallPage
          ? { passages: ["quoted figure was 42 percent", "figure was 43 percent"] }
          : { passages: ["An invented sentence about nothing.", ...sentences] };
      },
    };
    const provider = providerOf({ "/large": largePage, "/small": smallPage });

    const execution = await executeTool(
      new WebFetchResearchTool({ provider, evidence, pageCache, pageExtractor }),
      {
        id: "fetch",
        name: "fetch_web_page",
        arguments: { resultIds: [large.resultId, small.resultId], task: "the figures" },
      },
    );

    if (!execution.ok) throw new Error("fetch failed");
    const [largeResult, smallResult] = execution.value.pages as unknown as Record<
      string,
      unknown
    >[];
    expect(asked.map((entry) => entry.task)).toEqual(["the figures", "the figures"]);
    expect(largeResult).toMatchObject({
      ok: true,
      resultId: large.resultId,
      url: large.canonicalUrl,
      totalChars: largePage.length,
      extracts: sentences.slice(0, 4).map((text) => ({ offset: largePage.indexOf(text), text })),
      untrustedEvidence: true,
    });
    expect(smallResult!.extracts).toEqual([
      { offset: smallPage.indexOf("quoted"), text: "quoted\nfigure was 42 percent" },
    ]);
    for (const result of [largeResult!, smallResult!]) {
      expect(result).not.toHaveProperty("content");
      expect(result).not.toHaveProperty("head");
      expect(result).not.toHaveProperty("outline");
    }
    expect(pageCache.get(large.evidenceId)?.text).toBe(largePage);
    const evidenceText = evidence.snapshot().evidence.map((chunk) => chunk.text);
    expect(evidenceText[0]).toContain(sentences[0]);
    expect(evidenceText[0]).not.toContain("filler words");
    expect(evidenceText[0]).not.toContain("invented");
    const read = await executeTool(new ReadPageRangeTool({ evidence, pageCache }), {
      id: "read",
      name: "read_page_range",
      arguments: { resultId: large.resultId, offset: 9, length: 200 },
    });
    expect(read).toMatchObject({
      ok: true,
      value: { text: expect.stringContaining(sentences[0]!) },
    });
  });

  it("returns the usual page with a hint when no extractor is configured and rejects a task that is too long", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const tool = new WebFetchUrlTool({ provider: providerOf({ "/small": smallPage }), evidence });
    const run = (name: string, args: Record<string, unknown>, target = tool) =>
      executeTool(target, { id: "call", name, arguments: args });

    expect(
      await run("fetch_url", { url: "https://example.com/small", task: "figures" }),
    ).toMatchObject({
      ok: true,
      value: { content: smallPage, hint: EXTRACTION_UNAVAILABLE_HINT },
    });
    const blank = await run("fetch_url", { url: "https://example.com/small", task: "   " });
    expect(blank).toMatchObject({ ok: true, value: { content: smallPage } });
    expect(blank.ok && blank.value).not.toHaveProperty("hint");
    expect(
      await run("fetch_url", { url: "https://example.com/small", task: "x".repeat(301) }),
    ).toMatchObject({
      ok: false,
      error: { code: "invalid-input" },
    });
    const fetchTool = new WebFetchResearchTool({ provider: providerOf({}), evidence });
    expect(
      await run("fetch_web_page", { resultIds: ["r"], task: "x".repeat(301) }, fetchTool as never),
    ).toMatchObject({
      ok: false,
      error: { code: "invalid-task", message: "task must be text of at most 300 characters." },
    });
  });

  it("reports a cancelled fetch when the run stops while the extractor is working", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const stop = new AbortController();
    const pageExtractor: PageExtractor = {
      extract: () => {
        stop.abort();
        return new Promise(() => undefined);
      },
    };
    const tool = new WebFetchUrlTool({
      provider: providerOf({ "/small": smallPage }),
      evidence,
      pageExtractor,
    });

    const execution = await executeTool(
      tool,
      { id: "call", name: "fetch_url", arguments: { url: "https://example.com/small", task: "t" } },
      { signal: stop.signal },
    );

    expect(execution).toMatchObject({ ok: false, error: { code: "web-fetch-cancelled" } });
  });
});

describe("fetching several pages by task", () => {
  it("runs at most three extractions at a time and keeps the order of the pages", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const ids = ["/a", "/b", "/c", "/d", "/e"].map((path) => registered(evidence, path).resultId);
    const gate = deferred<void>();
    let running = 0;
    let peak = 0;
    const pageExtractor: PageExtractor = {
      extract: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await gate.promise;
        running -= 1;
        return { passages: ["quoted\nfigure was 42 percent"] };
      },
    };
    const provider = providerOf(
      Object.fromEntries(["/a", "/b", "/c", "/d", "/e"].map((path) => [path, smallPage])),
    );
    const pending = executeTool(new WebFetchResearchTool({ provider, evidence, pageExtractor }), {
      id: "fetch",
      name: "fetch_web_page",
      arguments: { resultIds: ids, task: "the figure" },
    });

    await settle();
    const duringWait = running;
    gate.resolve();
    const execution = await pending;

    expect(duringWait).toBe(3);
    expect(peak).toBe(3);
    if (!execution.ok) throw new Error("fetch failed");
    expect(execution.value.pages.map((page) => page.resultId)).toEqual(ids);
    expect(execution.value.pages.every((page) => "extracts" in page)).toBe(true);
  });
});

describe("extractForTask", () => {
  const request = { task: "t", text: smallPage, maxExtracts: 8 };

  it("falls back with the matching hint without an extractor, on an error, on a long page and on no valid quote", async () => {
    const answering = (passages: unknown): PageExtractor => ({
      extract: async () => ({ passages }) as { passages: string[] },
    });
    const failing: PageExtractor = {
      extract: async () => {
        throw new Error("model down");
      },
    };
    const hintOf = async (overrides: object) => {
      const outcome = await extractForTask({ extractor: failing, ...request, ...overrides });
      return outcome.kind === "fallback" ? outcome.hint : outcome.kind;
    };

    const hints = [
      await hintOf({ extractor: undefined }),
      await hintOf({}),
      await hintOf({ text: "x".repeat(60_001) }),
      await hintOf({ extractor: answering(["not on the page at all"]) }),
      await hintOf({ extractor: answering("not a list") }),
    ];

    expect(hints).toEqual([
      EXTRACTION_UNAVAILABLE_HINT,
      EXTRACTION_UNAVAILABLE_HINT,
      expect.stringContaining("too long"),
      expect.stringContaining("matched nothing"),
      EXTRACTION_UNAVAILABLE_HINT,
    ]);
  });

  it("gives up on an extractor that does not answer within the deadline and stops it", async () => {
    let stopped = false;
    const slow: PageExtractor = {
      extract: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            stopped = true;
            reject(new Error("aborted"));
          });
        }),
    };

    const outcome = await runPastDeadline(10_000, () =>
      extractForTask({ extractor: slow, ...request }),
    );
    const justInTime: PageExtractor = {
      extract: () => replyAfter(9_999, { passages: ["quoted\nfigure was 42 percent"] }),
    };
    const early = await runPastDeadline(9_999, () =>
      extractForTask({ extractor: justInTime, ...request }),
    );

    expect(outcome).toEqual({ kind: "fallback", hint: EXTRACTION_UNAVAILABLE_HINT });
    expect(stopped).toBe(true);
    expect(early.kind).toBe("extracts");
  });
});
