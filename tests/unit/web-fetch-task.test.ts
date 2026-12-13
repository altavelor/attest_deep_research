import {
  MIN_BATCH_OUTPUT_CHARS,
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_HEAD_CHARS,
  TASK_PASSAGE_CHARS,
  pageFingerprint,
} from "@core/web";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { ReadPageRangeTool } from "@adapters/research-tools/web/PageSearchTools";
import { WebFetchResearchTool } from "@adapters/research-tools/web/WebFetchResearchTool";
import { WebFetchUrlTool } from "@adapters/research-tools/web/WebFetchUrlTool";
import type { ChatWebPages, SearchProvider } from "@application/ports";
import { executeTool } from "@core/agent";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { deferred } from "../support/subAgentSessions";
import { replyAfter, runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const figure = "The quoted quasar figure was 42 percent last year.";
const largePage = `# Report\n\n${"filler words ".repeat(5_500)}\n\n${figure}`;
const smallPage = "The short report.";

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
      truncated: url.endsWith("/cut"),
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

function fetchUrl(
  evidence: ResearchEvidenceRegistry,
  provider: SearchProvider,
  path: string,
  task: string,
  webPages?: ChatWebPages,
  signal?: AbortSignal,
) {
  return executeTool(
    new WebFetchUrlTool({ provider, evidence, webPages }),
    { id: "fetch", name: "fetch_url", arguments: { url: `https://example.com${path}`, task } },
    { signal },
  );
}

describe("fetching by task", () => {
  it("returns a distant word match after embedding fails and registers its offset alongside the evidence head", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const storeSearch = vi.spyOn(webPages, "search");
    const other = registered(evidence, "/foreign");
    await webPages.save({
      evidenceId: other.evidenceId,
      url: other.canonicalUrl,
      finalUrl: other.canonicalUrl,
      title: "Foreign",
      snippet: "",
      contentType: "text/plain",
      text: "The quasar reading belongs to another page.",
      truncated: false,
      version: "version",
      status: "found",
    });
    vi.spyOn(webPages, "embed").mockRejectedValue(new Error("embedding unavailable"));

    const execution = await fetchUrl(
      evidence,
      providerOf({ "/large": largePage }),
      "/large",
      "quasar",
      webPages,
    );

    if (!execution.ok) throw new Error("fetch failed");
    const page = execution.value;
    expect(page).toMatchObject({
      taskRead: "extracts",
      head: largePage.slice(0, PAGE_HEAD_CHARS),
      outline: [expect.objectContaining({ title: "# Report", offset: 0 })],
      hint: expect.stringContaining("read_page_range"),
      untrustedEvidence: true,
    });
    expect(storeSearch).toHaveBeenCalledWith(
      "quasar",
      expect.objectContaining({ evidenceIds: [page.evidenceId] }),
    );
    expect(page).not.toHaveProperty("content");
    expect(page.extracts).toHaveLength(1);
    const passage = page.extracts![0]!;
    expect(passage.offset).toBeGreaterThan(60_000);
    expect(passage.text).toContain(figure);
    expect(largePage.slice(passage.offset, passage.offset + passage.text.length)).toBe(
      passage.text,
    );
    const chunk = evidence.snapshot().evidence.find((item) => item.id === page.evidenceId)!;
    expect(chunk.text).toBe(
      `${largePage.slice(0, PAGE_EVIDENCE_HEAD_CHARS)}\n\n[… offset ${passage.offset} …]\n${passage.text}`,
    );
    const read = await executeTool(new ReadPageRangeTool({ evidence, webPages }), {
      id: "read",
      name: "read_page_range",
      arguments: { resultId: page.resultId, offset: passage.offset, length: 500 },
    });
    expect(read).toMatchObject({ ok: true, value: { text: passage.text } });
  });

  it("returns whole pages unchanged within the inline share and skips their task lookup", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const search = vi.spyOn(webPages, "search");
    const provider = providerOf({ "/small": smallPage, "/blank": smallPage });
    for (const store of [webPages, undefined]) {
      expect(await fetchUrl(evidence, provider, "/small", "figures", store)).toMatchObject({
        ok: true,
        value: { content: smallPage, taskRead: "whole", truncated: false },
      });
    }
    const blank = await fetchUrl(evidence, provider, "/blank", "   ", webPages);
    expect(blank).toMatchObject({ ok: true, value: { content: smallPage } });
    expect(blank.ok && blank.value).not.toHaveProperty("taskRead");
    expect(search).not.toHaveBeenCalled();
  });

  it("returns pages whole in a batch of two and compact in a batch of four under the same output budget", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const report = `# Report\n\n${"filler ".repeat(670)}${figure}`;
    const paths = ["/a", "/b", "/c", "/d"];
    const ids = paths.map((path) => registered(evidence, path).resultId);
    const tool = new WebFetchResearchTool({
      provider: providerOf(Object.fromEntries(paths.map((path) => [path, report]))),
      evidence,
      webPages,
      maxBatchChars: MIN_BATCH_OUTPUT_CHARS,
    });
    const search = vi.spyOn(webPages, "search");
    const batch = (count: number) =>
      executeTool(tool, {
        id: `fetch-${count}`,
        name: "fetch_web_page",
        arguments: { resultIds: ids.slice(0, count), task: "quasar" },
      });

    const pair = await batch(2);
    expect(pair).toMatchObject({
      ok: true,
      value: { pages: Array.from({ length: 2 }, () => ({ taskRead: "whole", content: report })) },
    });
    expect(search).not.toHaveBeenCalled();

    const four = await batch(4);
    if (!four.ok) throw new Error("fetch failed");
    for (const page of four.value.pages) {
      expect(page).toMatchObject({
        ok: true,
        taskRead: "extracts",
        head: expect.any(String),
        extracts: [{ offset: expect.any(Number), text: expect.stringContaining(figure) }],
      });
      expect(page).not.toHaveProperty("content");
    }
    expect(four.value.pages).toHaveLength(4);
  });

  it("preserves a newer direct read when an earlier provider fallback finishes its task lookup", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const url = "https://example.com/large";
    const entry = evidence.registerWebResult(
      {
        url,
        title: "Report",
        snippet: "",
        rank: 1,
        providerText: `Old provider quasar note. ${"old report ".repeat(110)}`,
      },
      { callId: "search", query: "quasar" },
    );
    const provider = providerOf({ "/large": largePage });
    vi.mocked(provider.fetchPage!).mockResolvedValueOnce({
      ok: false,
      error: { code: "web-fetch-http", message: "Unavailable", retryable: true },
    });
    const searching = deferred<void>();
    const release = deferred<void>();
    const actualSearch = webPages.search;
    vi.spyOn(webPages, "search").mockImplementation(async (task, options) => {
      if (task === "old provider") {
        searching.resolve();
        await release.promise;
      }
      return actualSearch(task, options);
    });
    const tool = new WebFetchResearchTool({ provider, evidence, webPages });
    const read = (task: string, callId: string) =>
      executeTool(tool, {
        id: callId,
        name: "fetch_web_page",
        arguments: { resultIds: [entry.resultId], task },
      });

    const older = read("old provider", "older");
    await Promise.race([
      searching.promise,
      older.then(() => {
        throw new Error("The provider fallback did not reach the task lookup.");
      }),
    ]);
    const newer = await read("quasar", "newer");
    release.resolve();
    expect(newer).toMatchObject({
      ok: true,
      value: {
        pages: [
          {
            ok: true,
            taskRead: "extracts",
            extracts: [{ text: expect.stringContaining(figure) }],
          },
        ],
      },
    });
    expect(await older).toMatchObject({
      ok: true,
      value: {
        pages: [
          {
            ok: false,
            error: {
              code: "web-fetch-page-changed",
              message: "The page changed while matching the task. Fetch the page again.",
              retryable: true,
            },
          },
        ],
      },
    });
    const snapshot = evidence.snapshot();
    expect(snapshot.evidence[0]?.text).toContain(figure);
    expect(snapshot.evidence[0]?.text).not.toContain("Old provider");
    expect(evidence.resolveWebResult(entry.resultId)?.pageOrigin).toBe("direct");
  });

  it("returns compact fallback hints without matching words, and the usual view without a store", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const provider = providerOf({ "/large": largePage, "/cut": smallPage });
    const cached = await fetchUrl(evidence, provider, "/large", "unmatched", webPages);
    expect(cached).toMatchObject({
      ok: true,
      value: {
        totalChars: largePage.length,
        taskRead: "fallback",
        head: expect.any(String),
        outline: expect.any(Array),
        hint: expect.stringMatching(/No passage matched.*find_in_pages/u),
      },
    });
    expect(cached.ok && cached.value).not.toHaveProperty("extracts");
    expect(await fetchUrl(evidence, provider, "/cut", "figures")).toMatchObject({
      ok: true,
      value: {
        taskRead: "fallback",
        content: smallPage,
        hint: expect.stringContaining("unavailable"),
      },
    });
    expect(await fetchUrl(evidence, provider, "/large", "x".repeat(301), webPages)).toMatchObject({
      ok: false,
      error: { code: "invalid-input" },
    });
    expect(
      await executeTool(new WebFetchResearchTool({ provider, evidence }), {
        id: "fetch",
        name: "fetch_web_page",
        arguments: { resultIds: ["r"], task: "x".repeat(301) },
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "invalid-task", message: "task must be text of at most 300 characters." },
    });
  });

  it("ends a fetch cancelled during embedding without searching or registering page text", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const search = vi.spyOn(webPages, "search");
    const stop = new AbortController();
    vi.spyOn(webPages, "embed").mockImplementation((_id, signal) => {
      if (!signal) return Promise.resolve();
      stop.abort();
      return new Promise(() => undefined);
    });

    const execution = await fetchUrl(
      evidence,
      providerOf({ "/large": largePage }),
      "/large",
      "quasar",
      webPages,
      stop.signal,
    );

    expect(execution).toMatchObject({
      ok: false,
      error: { code: "web-fetch-cancelled", message: "Page fetch was cancelled." },
    });
    expect(search).not.toHaveBeenCalled();
    expect(evidence.snapshot().evidence[0]?.text).not.toContain(figure);
  });

  it("falls back to word lookup at the embedding deadline and lets an earlier embedding finish", async () => {
    const outcomes: { matches: unknown; abortedAtLookup: boolean | undefined }[] = [];
    for (const deadline of [29_999, 30_000]) {
      const evidence = new ResearchEvidenceRegistry();
      const webPages = fakeChatWebPages();
      let waitSignal: AbortSignal | undefined;
      let abortedAtLookup: boolean | undefined;
      vi.spyOn(webPages, "embed").mockImplementation((_id, signal) => {
        if (!signal) return Promise.resolve();
        waitSignal = signal;
        return replyAfter(29_999 + (deadline === 30_000 ? 2 : 0), undefined);
      });
      const wordSearch = webPages.search;
      vi.spyOn(webPages, "search").mockImplementation((query, options) => {
        abortedAtLookup = waitSignal?.aborted;
        return wordSearch(query, options);
      });

      const execution = await runPastDeadline(deadline, () =>
        fetchUrl(evidence, providerOf({ "/large": largePage }), "/large", "quasar", webPages),
      );

      outcomes.push({
        matches: execution.ok && execution.value.taskRead,
        abortedAtLookup,
      });
    }
    expect(outcomes).toEqual([
      { matches: "extracts", abortedAtLookup: false },
      { matches: "extracts", abortedAtLookup: true },
    ]);
  });

  it("clips the highest ranked passage at the task limit without splitting a character", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const offset = 25_000;
    const hit = `quasar${"x".repeat(TASK_PASSAGE_CHARS - 7)}😀tail`;
    const page = `${"y".repeat(offset)}${hit}`;
    vi.spyOn(webPages, "search").mockImplementation(async (_task, { evidenceIds }) => ({
      matches: "meaning-and-words",
      hits: [
        { evidenceId: evidenceIds![0]!, offset: 0, text: "stale hit", score: 3 },
        { evidenceId: evidenceIds![0]!, offset, text: hit, score: 2 },
        { evidenceId: evidenceIds![0]!, offset: 2_100, text: "y".repeat(10), score: 1 },
      ],
    }));

    const executed = await fetchUrl(
      evidence,
      providerOf({ "/large": page }),
      "/large",
      "quasar",
      webPages,
    );

    expect(executed).toMatchObject({
      ok: true,
      value: {
        taskRead: "extracts",
        extracts: [{ offset, text: hit.slice(0, TASK_PASSAGE_CHARS - 1) }],
      },
    });
  });

  it("returns the passage text this call could add to an almost full evidence entry", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const entry = registered(evidence, "/large");
    const webPages = fakeChatWebPages();
    const offset = 25_000;
    const hit = `quasar${"x".repeat(2_000)}`;
    const page = `${"y".repeat(offset)}${hit}`;
    evidence.upgradeWebPage(entry.resultId, {
      content: page.slice(0, PAGE_EVIDENCE_HEAD_CHARS),
      finalUrl: entry.canonicalUrl,
      truncated: false,
      callId: "earlier",
      version: pageFingerprint(page),
    });
    evidence.addWebPassages(
      entry.resultId,
      [{ offset: 2_500, text: page.slice(2_500, 15_500) }],
      "earlier",
    );
    vi.spyOn(webPages, "search").mockResolvedValue({
      matches: "meaning-and-words",
      hits: [
        { evidenceId: entry.evidenceId, offset, text: hit, score: 2 },
        {
          evidenceId: entry.evidenceId,
          offset: 17_000,
          text: page.slice(17_000, 18_000),
          score: 1,
        },
      ],
    });

    const executed = await fetchUrl(
      evidence,
      providerOf({ "/large": page }),
      "/large",
      "quasar",
      webPages,
    );

    if (!executed.ok) throw new Error("fetch failed");
    expect(executed.value.extracts).toHaveLength(1);
    const passage = executed.value.extracts![0]!;
    expect(passage.offset).toBe(offset);
    expect(passage.text).toContain("quasar");
    expect(passage.text.length).toBeLessThan(hit.length);
    expect(evidence.snapshot().evidence[0]!.text).toContain(
      `[… offset ${offset} …]\n${passage.text}`,
    );
  });

  it("keeps the highest ranked hit when a touching prefix makes its merged passage too large for evidence", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const entry = registered(evidence, "/large");
    const webPages = fakeChatWebPages();
    const offset = 25_000;
    const lower = "a".repeat(321);
    const top = `quasar${"b".repeat(301)}`;
    const suffix = "c".repeat(200);
    const topOffset = offset + lower.length;
    const page = `${"y".repeat(offset)}${lower}${top}${suffix}`;
    evidence.upgradeWebPage(entry.resultId, {
      content: page.slice(0, PAGE_EVIDENCE_HEAD_CHARS),
      finalUrl: entry.canonicalUrl,
      truncated: false,
      callId: "earlier",
      version: pageFingerprint(page),
    });
    evidence.addWebPassages(
      entry.resultId,
      [{ offset: 2_500, text: page.slice(2_500, 16_100) }],
      "earlier",
    );
    const topHit = {
      evidenceId: entry.evidenceId,
      offset: topOffset,
      text: top,
      score: 3,
      preferred: { offset: 50_000, text: "Unverified metadata." },
    };
    vi.spyOn(webPages, "search").mockResolvedValue({
      matches: "meaning-and-words",
      hits: [
        topHit,
        { evidenceId: entry.evidenceId, offset, text: lower, score: 2 },
        { evidenceId: entry.evidenceId, offset: topOffset + top.length, text: suffix, score: 1 },
      ],
    });

    const executed = await fetchUrl(
      evidence,
      providerOf({ "/large": page }),
      "/large",
      "quasar",
      webPages,
    );

    if (!executed.ok) throw new Error("fetch failed");
    expect(executed.value.taskRead).toBe("extracts");
    expect(executed.value.extracts).toEqual([{ offset: topOffset, text: top }]);
    expect(evidence.snapshot().evidence[0]!.text).toContain(`[… offset ${topOffset} …]\n${top}`);
  });

  it("keeps five pages in order and fits ranked, merged passages into each page's serialized share", async () => {
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const paths = ["/a", "/b", "/c", "/d", "/e"];
    const entries = paths.map((path) => registered(evidence, path));
    const escaped = '\\"'.repeat(6_000);
    const page = `# Report\n\n${"other lines\n".repeat(3_000)}${escaped}`;
    vi.spyOn(webPages, "search").mockImplementation(async (_query, options) => {
      const id = options.evidenceIds![0]!;
      const ranges =
        id === entries[0]!.evidenceId
          ? [
              [1_600, 2_100],
              [2_000, 2_400],
              [1_300, 1_600],
              [100, 150],
            ]
          : [
              [page.length - escaped.length, page.length],
              [1_000, 1_050],
            ];
      return {
        matches: "meaning-and-words",
        hits: ranges.map(([start, end], rank) => ({
          evidenceId: id,
          offset: start!,
          text: page.slice(start!, end),
          score: 1 / (rank + 1),
        })),
      };
    });
    const executed = await executeTool(
      new WebFetchResearchTool({
        provider: providerOf(Object.fromEntries(paths.map((path) => [path, page]))),
        evidence,
        webPages,
        maxBatchChars: MIN_BATCH_OUTPUT_CHARS,
      }),
      {
        id: "fetch",
        name: "fetch_web_page",
        arguments: { resultIds: entries.map(({ resultId }) => resultId), task: "the figure" },
      },
    );

    if (!executed.ok) throw new Error("fetch failed");
    expect(JSON.stringify(executed).length).toBeLessThanOrEqual(MIN_BATCH_OUTPUT_CHARS);
    expect(executed.value.pages.map((entry) => entry.resultId)).toEqual(
      entries.map(({ resultId }) => resultId),
    );
    const extracts = executed.value.pages.map((entry) => {
      if (!entry.ok) throw new Error(entry.error.message);
      expect(entry).toMatchObject({
        taskRead: "extracts",
        head: expect.any(String),
        outline: expect.any(Array),
      });
      expect(JSON.stringify(entry).length).toBeLessThanOrEqual(
        MIN_BATCH_OUTPUT_CHARS / paths.length,
      );
      return entry.extracts!;
    });
    expect(extracts[0]).toEqual([
      { offset: 100, text: page.slice(100, 150) },
      { offset: 1_300, text: page.slice(1_300, 2_400) },
    ]);
    for (const passages of extracts.slice(1)) {
      const offset = page.length - escaped.length;
      expect(passages).toHaveLength(1);
      expect(passages[0]!.offset).toBe(offset);
      expect(passages[0]!.text.length).toBeGreaterThan(0);
      expect(passages[0]!.text.length).toBeLessThan(escaped.length);
      expect(passages[0]!.text).toBe(page.slice(offset, offset + passages[0]!.text.length));
    }
  });
});
