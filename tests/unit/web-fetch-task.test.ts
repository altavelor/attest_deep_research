import { MIN_BATCH_OUTPUT_CHARS } from "@core/web";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { RunChatWebPages } from "@adapters/chat-web";
import { ReadPageRangeTool } from "@adapters/research-tools/web/PageSearchTools";
import { WebFetchResearchTool } from "@adapters/research-tools/web/WebFetchResearchTool";
import { WebFetchUrlTool } from "@adapters/research-tools/web/WebFetchUrlTool";
import {
  EXTRACTION_CUT_HINT,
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
const largePage = `# Report\n${sentences.join("\n\n")}\n\n${"filler words ".repeat(2_000)}`;
const smallPage = "The  quoted\nfigure was 42 percent last year.";

function openPageCache() {
  return new RunChatWebPages(4_000_000);
}

const pageImage = {
  id: "page:https://example.com/figure.jpg",
  origin: "page" as const,
  fullUrl: "https://example.com/figure.jpg",
  alt: "",
  sourceUrl: "https://example.com/article",
  sourceLabel: "example.com",
  description: "A chart of the figures",
  descriptionSource: "context" as const,
};

function providerOf(pages: Record<string, string>): SearchProvider {
  return {
    search: vi.fn(),
    fetchPage: vi.fn(async (url: string) => ({
      pageImages: [pageImage],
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
  it("returns only verbatim extracts of a long page, a short page whole without asking the extractor, keeps the page readable and records the extracts as read text", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = openPageCache();
    const large = registered(evidence, "/large");
    const small = registered(evidence, "/small");
    const asked: { task: string; text: string }[] = [];
    const pageExtractor: PageExtractor = {
      extract: async ({ task, text }) => {
        asked.push({ task, text });
        return { passages: ["An invented sentence about nothing.", ...sentences] };
      },
    };
    const provider = providerOf({ "/large": largePage, "/small": smallPage });

    const execution = await executeTool(
      new WebFetchResearchTool({
        provider,
        evidence,
        webPages,
        pageExtractor,
        artifacts: new AnswerArtifactRegistry(),
      }),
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
    expect(asked).toEqual([{ task: "the figures", text: largePage }]);
    expect(largeResult).toMatchObject({
      ok: true,
      taskRead: "extracts",
      resultId: large.resultId,
      url: large.canonicalUrl,
      totalChars: largePage.length,
      extracts: sentences.slice(0, 5).map((text) => ({ offset: largePage.indexOf(text), text })),
      untrustedEvidence: true,
    });
    expect(smallResult).toMatchObject({
      content: smallPage,
      taskRead: "whole",
      hint: expect.stringContaining("short enough"),
    });
    expect(smallResult).not.toHaveProperty("extracts");
    expect(smallResult).toMatchObject({ images: [{ description: pageImage.description }] });
    expect(largeResult).not.toHaveProperty("images");
    expect(largeResult).not.toHaveProperty("imageIds");
    expect(largeResult).not.toHaveProperty("content");
    expect(largeResult).not.toHaveProperty("head");
    expect(largeResult).not.toHaveProperty("outline");
    expect(await webPages.text(large.evidenceId)).toBe(largePage);
    const evidenceText = evidence.snapshot().evidence.map((chunk) => chunk.text);
    expect(evidenceText[0]).toContain(sentences[0]);
    expect(evidenceText[0]).not.toContain("filler words");
    expect(evidenceText[0]).not.toContain("invented");
    expect(evidenceText).toContain(smallPage);
    const read = await executeTool(new ReadPageRangeTool({ evidence, webPages }), {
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
    const tool = new WebFetchUrlTool({
      provider: providerOf({ "/small": smallPage, "/large": largePage }),
      evidence,
      webPages: openPageCache(),
    });
    const run = (name: string, args: Record<string, unknown>, target = tool) =>
      executeTool(target, { id: "call", name, arguments: args });

    expect(
      await run("fetch_url", { url: "https://example.com/large", task: "figures" }),
    ).toMatchObject({
      ok: true,
      value: {
        totalChars: largePage.length,
        taskRead: "fallback",
        hint: expect.stringContaining(EXTRACTION_UNAVAILABLE_HINT),
      },
    });
    const blank = await run("fetch_url", { url: "https://example.com/small", task: "   " });
    expect(blank).toMatchObject({ ok: true, value: { content: smallPage } });
    expect(blank.ok && blank.value).not.toHaveProperty("hint");
    expect(blank.ok && blank.value).not.toHaveProperty("taskRead");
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

  it("skips the extractor for a short page with or without a cache but still asks it about a page cut by the provider or over the content cap", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const extract = vi.fn(async () => ({ passages: [] as string[] }));
    const pageExtractor: PageExtractor = { extract };
    const fetchPage = vi.fn(async (url: string) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: url.endsWith("/long") ? "x".repeat(25_000) : smallPage,
      contentType: "text/html",
      bytes: 1,
      truncated: url.endsWith("/cut"),
      redirects: [],
    }));
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const fetch = (path: string, webPages?: RunChatWebPages) =>
      executeTool(new WebFetchUrlTool({ provider, evidence, pageExtractor, webPages }), {
        id: "call",
        name: "fetch_url",
        arguments: { url: `https://example.com${path}`, task: "t" },
      });

    const plain = await fetch("/plain");
    const cached = await fetch("/cached", openPageCache());
    expect(extract).not.toHaveBeenCalled();
    for (const execution of [plain, cached]) {
      expect(execution).toMatchObject({
        ok: true,
        value: { content: smallPage, taskRead: "whole", truncated: false },
      });
    }

    const cut = await fetch("/cut");
    expect(extract).toHaveBeenCalledOnce();
    expect(cut).toMatchObject({ ok: true, value: { content: smallPage, taskRead: "fallback" } });

    const long = await fetch("/long");
    expect(extract).toHaveBeenCalledTimes(2);
    expect(long).toMatchObject({ ok: true, value: { taskRead: "fallback" } });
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
      provider: providerOf({ "/large": largePage }),
      evidence,
      pageExtractor,
      webPages: openPageCache(),
    });

    const execution = await executeTool(
      tool,
      { id: "call", name: "fetch_url", arguments: { url: "https://example.com/large", task: "t" } },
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
        return { passages: [sentences[0]!] };
      },
    };
    const provider = providerOf(
      Object.fromEntries(["/a", "/b", "/c", "/d", "/e"].map((path) => [path, largePage])),
    );
    const webPages = openPageCache();
    const pending = executeTool(
      new WebFetchResearchTool({ provider, evidence, pageExtractor, webPages }),
      {
        id: "fetch",
        name: "fetch_web_page",
        arguments: { resultIds: ids, task: "the figure" },
      },
    );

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

describe("fetching pages of 4.8k characters by task", () => {
  const page = `${sentences.join("\n\n")}\n${"filler ".repeat(650)}`;

  it("returns them whole in a batch of two and extracts from them in a batch of four", async () => {
    const extract = vi.fn(async () => ({ passages: [sentences[0]!] }));
    const outcomes: string[][] = [];
    for (const count of [2, 4]) {
      const evidence = new ResearchEvidenceRegistry();
      const paths = Array.from({ length: count }, (_, index) => `/p${index}`);
      const ids = paths.map((path) => registered(evidence, path).resultId);
      const provider = providerOf(Object.fromEntries(paths.map((path) => [path, page])));
      const execution = await executeTool(
        new WebFetchResearchTool({
          provider,
          evidence,
          webPages: openPageCache(),
          pageExtractor: { extract },
          maxBatchChars: MIN_BATCH_OUTPUT_CHARS,
        }),
        { id: "fetch", name: "fetch_web_page", arguments: { resultIds: ids, task: "the facts" } },
      );
      if (!execution.ok) throw new Error("fetch failed");
      outcomes.push(
        execution.value.pages.map((entry) => (entry as { taskRead?: string }).taskRead!),
      );
    }

    expect(page.length).toBeGreaterThan(4_700);
    expect(page.length).toBeLessThan(5_000);
    expect(outcomes).toEqual([Array(2).fill("whole"), Array(4).fill("extracts")]);
    expect(extract).toHaveBeenCalledTimes(4);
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

  it("passes the number of quotes asked for to the extractor and says when its reply was cut without any quote", async () => {
    const asked: Array<number | undefined> = [];
    const cutShort: PageExtractor = {
      extract: async ({ maxExtracts }) => {
        asked.push(maxExtracts);
        return { passages: [], cut: true };
      },
    };

    const outcome = await extractForTask({ extractor: cutShort, ...request, maxExtracts: 2 });

    expect(outcome).toEqual({ kind: "fallback", hint: EXTRACTION_CUT_HINT });
    expect(asked).toEqual([2]);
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

    const outcome = await runPastDeadline(30_000, () =>
      extractForTask({ extractor: slow, ...request }),
    );
    const justInTime: PageExtractor = {
      extract: () => replyAfter(29_999, { passages: ["quoted\nfigure was 42 percent"] }),
    };
    const early = await runPastDeadline(29_999, () =>
      extractForTask({ extractor: justInTime, ...request }),
    );

    expect(outcome).toEqual({ kind: "fallback", hint: EXTRACTION_UNAVAILABLE_HINT });
    expect(stopped).toBe(true);
    expect(early.kind).toBe("extracts");
  });
});
