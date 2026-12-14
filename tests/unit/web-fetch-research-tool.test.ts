import { MIN_BATCH_OUTPUT_CHARS } from "@core/web";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { executeTool } from "@core/agent";
import {
  BATCH_ATTEMPT_TIMEOUT_MS,
  BATCH_PAGE_TIMEOUT_MS,
  WebFetchResearchTool,
} from "@adapters/research-tools/web/WebFetchResearchTool";
import {
  SearchProvider,
  type ChatWebSavedDownload,
  type WebPageFetchOptions,
} from "@application/ports";
import {
  DEFAULT_FETCH_OPTIONS,
  fetchRegisteredWebPage,
} from "@adapters/research-tools/web/fetchRegisteredWebPage";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { WebFetchUrlTool } from "@adapters/research-tools/web/WebFetchUrlTool";
import { WebFetchSectionTool } from "@adapters/research-tools/web/WebFetchSectionTool";
import { FetchFallbackChain } from "@application/web";
import { pageFingerprint } from "@core/web";
import { settle } from "../support/async";
import { deferred } from "../support/subAgentSessions";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

describe("WebFetchResearchTool", () => {
  it("rejects unknown and cross-registry handles before network access", async () => {
    const fetchPage = vi.fn();
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const owner = new ResearchEvidenceRegistry({ createHandle: () => "owner-handle" });
    const other = new ResearchEvidenceRegistry({ createHandle: () => "other-handle" });
    const registered = owner.registerWebResult(
      { url: "https://example.com", title: "Example", snippet: "Snippet", rank: 1 },
      { callId: "search", query: "query" },
    );
    const tool = new WebFetchResearchTool({ provider, evidence: other });

    const execution = await executeTool(tool, {
      id: "fetch",
      name: "fetch_web_page",
      arguments: { resultIds: [registered.resultId, "missing-handle"] },
    });
    expect(execution).toMatchObject({
      ok: true,
      value: {
        pages: [
          { ok: false, error: { code: "unknown-web-result" } },
          { ok: false, error: { code: "unknown-web-result" } },
        ],
        diagnostics: { requested: 2, fetched: 0, failed: 2 },
      },
    });
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("rejects an empty resultIds array", async () => {
    const provider: SearchProvider = { search: vi.fn(), fetchPage: vi.fn() };
    const evidence = new ResearchEvidenceRegistry({ createHandle: () => "h" });
    const tool = new WebFetchResearchTool({ provider, evidence });

    await expect(
      executeTool(tool, { id: "fetch", name: "fetch_web_page", arguments: { resultIds: [] } }),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid-result-id" } });
  });

  it("fetches registered URLs in parallel and upgrades evidence without changing citation identity", async () => {
    let handleSeq = 0;
    const fetchPage = vi.fn(async (url: string) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: `content of ${url}`,
      contentType: "text/html",
      bytes: 100,
      truncated: false,
      redirects: [url],
    }));
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const evidence = new ResearchEvidenceRegistry({ createHandle: () => `page-${handleSeq++}` });
    const first = evidence.registerWebResult(
      {
        url: "https://a.example/article",
        title: "A",
        snippet: "sa",
        rank: 1,
        providerText: "a".repeat(1_000),
      },
      { callId: "search", query: "query" },
    );
    const second = evidence.registerWebResult(
      { url: "https://b.example/article", title: "B", snippet: "sb", rank: 2 },
      { callId: "search", query: "query" },
    );
    const beforeIds = evidence.snapshot().citations.map((c) => c.id);
    const tool = new WebFetchResearchTool({ provider, evidence });

    const execution = await executeTool(tool, {
      id: "fetch",
      name: "fetch_web_page",
      arguments: { resultIds: [first.resultId, second.resultId] },
    });

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(execution).toMatchObject({
      ok: true,
      value: {
        pages: [
          {
            ok: true,
            evidenceId: first.evidenceId,
            content: "content of https://a.example/article",
          },
          {
            ok: true,
            evidenceId: second.evidenceId,
            content: "content of https://b.example/article",
          },
        ],
        diagnostics: { requested: 2, fetched: 2, failed: 0, untrustedEvidence: true },
      },
    });
    if (execution.ok) expect(execution.value.pages[0]).not.toHaveProperty("origin");
    expect(evidence.snapshot().citations.map((c) => c.id)).toEqual(beforeIds);
  });

  it("reserves the last evidence slot before starting a parallel download", async () => {
    const fetchPage = vi.fn(async (url: string) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: "Page content",
      contentType: "text/html",
      bytes: 12,
      truncated: false,
      redirects: [],
    }));
    const evidence = new ResearchEvidenceRegistry({ maxOpenedWebPages: 1 });
    const [first, second] = ["a", "b"].map((path) =>
      evidence.registerWebResult(
        { url: `https://example.com/${path}`, title: path, snippet: "Snippet", rank: 1 },
        { callId: "search", query: "q" },
      ),
    );
    const tool = new WebFetchResearchTool({ provider: { search: vi.fn(), fetchPage }, evidence });

    const execution = await executeTool(tool, {
      id: "fetch",
      name: "fetch_web_page",
      arguments: { resultIds: [first.resultId, second.resultId] },
    });

    expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([first.canonicalUrl]);
    expect(evidence.remainingWebCapacity()).toBe(0);
    expect(execution).toMatchObject({
      ok: true,
      value: {
        pages: [
          { ok: true, resultId: first.resultId },
          {
            ok: false,
            resultId: second.resultId,
            error: {
              code: "web-result-capacity",
              message:
                "Too many web results registered for this answer. Results returned by earlier searches remain usable and citable — synthesize the answer from the evidence you already have instead of fetching more pages.",
            },
          },
        ],
      },
    });
  });

  it("frees the slot only after both failed downloads of a listed page release it", async () => {
    const evidence = new ResearchEvidenceRegistry({ maxOpenedWebPages: 1 });
    const { resultId } = evidence.registerWebResult(
      { url: "https://example.com/page", title: "Page", snippet: "Snippet", rank: 1 },
      { callId: "search", query: "q" },
    );
    const failure = {
      ok: false as const,
      error: { code: "web-fetch-timeout", message: "Page fetch timed out.", retryable: true },
    };
    const first = deferred<typeof failure>();
    const second = deferred<typeof failure>();
    const fetchPage = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const deps = { evidence, provider: { search: vi.fn(), fetchPage } };

    const firstFetch = fetchRegisteredWebPage(deps, resultId, "first");
    const secondFetch = fetchRegisteredWebPage(deps, resultId, "second");
    expect(evidence.remainingWebCapacity()).toBe(0);
    first.resolve(failure);
    await expect(firstFetch).resolves.toEqual(failure);
    expect(evidence.remainingWebCapacity()).toBe(0);

    second.resolve(failure);
    await expect(secondFetch).resolves.toEqual(failure);
    expect(evidence.remainingWebCapacity()).toBe(1);
  });

  it("de-duplicates repeated resultIds", async () => {
    const fetchPage = vi.fn(async (url: string) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: "x",
      contentType: "text/html",
      bytes: 1,
      truncated: false,
      redirects: [url],
    }));
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const evidence = new ResearchEvidenceRegistry({ createHandle: () => "dup-handle" });
    const registered = evidence.registerWebResult(
      { url: "https://example.com/article", title: "Article", snippet: "s", rank: 1 },
      { callId: "search", query: "query" },
    );
    const tool = new WebFetchResearchTool({ provider, evidence });

    const execution = await executeTool(tool, {
      id: "fetch",
      name: "fetch_web_page",
      arguments: { resultIds: [registered.resultId, registered.resultId] },
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(execution).toMatchObject({
      ok: true,
      value: { diagnostics: { requested: 1, fetched: 1 } },
    });
  });

  it("reports structured provider policy failures per page while keeping the batch ok", async () => {
    const provider: SearchProvider = {
      search: vi.fn(),
      fetchPage: vi.fn().mockResolvedValue({
        ok: false,
        error: { code: "web-fetch-timeout", message: "Page fetch timed out.", retryable: true },
      }),
    };
    const evidence = new ResearchEvidenceRegistry({ createHandle: () => "timeout-handle" });
    evidence.registerWebResult(
      { url: "https://example.com", title: "Example", snippet: "Snippet", rank: 1 },
      { callId: "search", query: "query" },
    );
    const tool = new WebFetchResearchTool({ provider, evidence });

    await expect(
      executeTool(tool, {
        id: "fetch",
        name: "fetch_web_page",
        arguments: { resultIds: ["timeout-handle"] },
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        pages: [
          {
            ok: false,
            resultId: "timeout-handle",
            error: { code: "web-fetch-timeout", retryable: true },
          },
        ],
        diagnostics: { requested: 1, fetched: 0, failed: 1 },
      },
    });
  });

  it("uses enough provider text after HTTP failure or rejection and caches a compact large page", async () => {
    const httpFailure = {
      ok: false as const,
      error: {
        code: "web-fetch-http",
        message: "Page fetch returned HTTP 403.",
        retryable: false,
        details: { status: 403 },
      },
    };
    const fetchPage = vi.fn(async (url: string) => {
      if (url.endsWith("/large")) throw new Error("Connection closed");
      return httpFailure;
    });
    const provider: SearchProvider = { search: vi.fn(), fetchPage };
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const providerText = "a".repeat(1_000);
    const largeText = "# Article\n".padEnd(12_000, "a");
    const register = (path: string, text: string) =>
      evidence.registerWebResult(
        {
          url: `https://example.com/${path}`,
          title: path,
          snippet: "s",
          rank: 1,
          providerText: text,
        },
        { callId: "search", query: "q" },
      );
    const inline = register("inline", providerText);
    const short = register("short", "b".repeat(999));
    const large = register("large", largeText);
    const execution = await executeTool(
      new WebFetchResearchTool({
        provider,
        evidence,
        webPages,
        maxBatchChars: MIN_BATCH_OUTPUT_CHARS,
      }),
      {
        id: "fetch",
        name: "fetch_web_page",
        arguments: { resultIds: [inline.resultId, short.resultId, large.resultId] },
      },
    );

    const hint =
      "Text supplied by the search provider because the page could not be fetched; it may be incomplete.";
    expect(execution).toMatchObject({
      ok: true,
      value: {
        pages: [
          {
            ok: true,
            resultId: inline.resultId,
            content: providerText,
            finalUrl: inline.canonicalUrl,
            contentType: "text/plain",
            truncated: true,
            origin: "search-provider",
            directFetchError: "web-fetch-http",
            hint,
            untrustedEvidence: true,
          },
          { ...httpFailure, resultId: short.resultId },
          {
            ok: true,
            resultId: large.resultId,
            head: expect.stringMatching(/^# Article\n/),
            outline: [{ offset: 0, title: "# Article" }],
            totalChars: 12_000,
            origin: "search-provider",
            directFetchError: "web-fetch-failed",
            hint: `${hint} Large page: use find_in_pages and read_page_range to read it.`,
          },
        ],
      },
    });
    if (execution.ok) expect(execution.value.pages[2]).not.toHaveProperty("content");
    expect(execution.diagnostic).toEqual({
      origin: "search-provider",
      directFetchErrors: ["web-fetch-http", "web-fetch-failed"],
    });
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(await webPages.text(large.evidenceId)).toBe(largeText);
    expect(evidence.snapshot().evidence[0]).toMatchObject({
      text: providerText,
      source: { wasContentFetched: true },
    });
  });

  it("returns the direct fetch failure for a hit whose provider text was evicted", async () => {
    const failure = {
      ok: false as const,
      error: { code: "web-fetch-http", message: "HTTP 403.", retryable: false },
    };
    const fetchPage = vi.fn().mockResolvedValue(failure);
    const evidence = new ResearchEvidenceRegistry();
    const hits = Array.from({ length: 51 }, (_, index) =>
      evidence.registerWebResult(
        {
          url: `https://example.com/${index}`,
          title: "Page",
          snippet: "s",
          rank: 1,
          providerText: "a".repeat(12_000),
        },
        { callId: "search", query: "q" },
      ),
    );
    const tool = new WebFetchResearchTool({ provider: { search: vi.fn(), fetchPage }, evidence });

    const execution = await executeTool(tool, {
      id: "fetch",
      name: "fetch_web_page",
      arguments: { resultIds: [hits[0]!.resultId, hits[1]!.resultId] },
    });

    expect(evidence.resolveWebResult(hits[0]!.resultId)).not.toHaveProperty("providerText");
    expect(execution).toMatchObject({
      ok: true,
      value: {
        pages: [
          { ...failure, resultId: hits[0]!.resultId },
          { ok: true, resultId: hits[1]!.resultId, origin: "search-provider" },
        ],
      },
    });
  });

  it("retains provider policy and cancellation failures even when search supplied page text", async () => {
    const policyFailures = [
      {
        code: "web-fetch-resource-restricted",
        message: "Page is outside the sub-agent resource allow-list.",
      },
      { code: "unsafe-web-url", message: "The registered web URL is not allowed." },
      {
        code: "web-fetch-redirect",
        message: "Redirect target is not allowed.",
        details: { reason: "non-public-address" },
      },
      { code: "web-fetch-cancelled", message: "Page fetch was cancelled." },
    ].map((error) => ({ ok: false as const, error: { ...error, retryable: false } }));
    const fetchPage = vi.fn(async (url: string) => {
      if (url.endsWith("/abort")) throw new DOMException("Aborted", "AbortError");
      return policyFailures[Number(url.split("/").at(-1))]!;
    });
    const evidence = new ResearchEvidenceRegistry();
    const resultIds = [...policyFailures.keys(), "abort"].map(
      (path) =>
        evidence.registerWebResult(
          {
            url: `https://example.com/${path}`,
            title: "Page",
            snippet: "s",
            rank: 1,
            providerText: "a".repeat(1_000),
          },
          { callId: "search", query: "q" },
        ).resultId,
    );
    const webPages = fakeChatWebPages();
    const tool = new WebFetchResearchTool({
      provider: { search: vi.fn(), fetchPage },
      evidence,
      webPages,
    });

    const execution = await executeTool(tool, {
      id: "fetch",
      name: "fetch_web_page",
      arguments: { resultIds },
    });

    expect(execution).toMatchObject({
      ok: true,
      value: {
        pages: [...policyFailures, policyFailures[3]!].map((failure, i) => ({
          ...failure,
          resultId: resultIds[i],
        })),
      },
    });
    expect(await webPages.list()).toHaveLength(0);
    expect(evidence.snapshot().evidence.every((chunk) => chunk.text === "s")).toBe(true);
  });

  it("preserves the first failure when a nested fetch attempt returns a safety failure", async () => {
    const firstFailure = {
      ok: false as const,
      error: { code: "web-fetch-http", message: "Page fetch returned HTTP 403.", retryable: false },
    };
    const nested = new FetchFallbackChain({
      primary: { search: vi.fn(), fetchPage: vi.fn().mockResolvedValue(firstFailure) },
      fallbacks: [
        {
          id: "nested-redirect",
          fetchPage: vi.fn().mockResolvedValue({
            ok: false,
            error: {
              code: "web-fetch-redirect",
              message: "Redirect target is not allowed.",
              retryable: false,
              details: { reason: "non-public-address" },
            },
          }),
        },
      ],
    });
    const provider = new FetchFallbackChain({
      primary: { search: vi.fn(), fetchPage: vi.fn().mockResolvedValue(firstFailure) },
      fallbacks: [{ id: "nested", fetchPage: nested.fetchPage.bind(nested) }],
    });
    const evidence = new ResearchEvidenceRegistry();
    const { resultId } = evidence.registerWebResult(
      {
        url: "https://example.com/article",
        title: "A",
        snippet: "Snippet",
        rank: 1,
        providerText: "p".repeat(1_000),
      },
      { callId: "search", query: "q" },
    );

    await expect(
      fetchRegisteredWebPage({ provider, evidence }, resultId, "fetch"),
    ).resolves.toMatchObject(firstFailure);
    expect(evidence.snapshot().evidence[0]?.text).toBe("Snippet");
  });

  it("caps provider text before computing the page identity and outline", async () => {
    const head = "# First\n".padEnd(900, "a");
    const providerText = `${head}\n# Too late\n${"b".repeat(1_000)}`;
    const provider = { search: vi.fn(), fetchPage: vi.fn().mockRejectedValue(new Error("Failed")) };
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages(head.length);
    const { resultId, evidenceId } = evidence.registerWebResult(
      { url: "https://example.com/article", title: "A", snippet: "Snippet", rank: 1, providerText },
      { callId: "search", query: "q" },
    );

    await expect(
      fetchRegisteredWebPage(
        { provider, evidence, webPages },
        resultId,
        "fetch",
        undefined,
        undefined,
        undefined,
        700,
      ),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        totalChars: head.length,
        truncated: true,
        directFetchError: "web-fetch-failed",
        outline: [{ offset: 0, title: "# First" }],
        origin: "search-provider",
      },
    });
    expect(await webPages.get(evidenceId)).toMatchObject({
      text: head,
      version: pageFingerprint(head),
    });
    expect(evidence.snapshot().evidence[0]?.text).toBe(head);

    await expect(
      fetchRegisteredWebPage({ provider, evidence }, resultId, "bounded", 300),
    ).resolves.toMatchObject({
      ok: true,
      value: { content: head.slice(0, 300), totalChars: 300, origin: "search-provider" },
    });
  });

  it("keeps direct evidence and the stored page when a concurrent section fetch subsequently fails", async () => {
    const response = deferred<never>();
    const fetchPage = vi
      .fn(async (url: string) => ({
        ok: true as const,
        url,
        finalUrl: url,
        content: "Direct content",
        contentType: "text/plain",
        truncated: false,
        bytes: 14,
        redirects: [],
      }))
      .mockImplementationOnce(() => response.promise);
    const provider = { search: vi.fn(), fetchPage };
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const { resultId, evidenceId } = evidence.registerWebResult(
      {
        url: "https://example.com/article",
        title: "A",
        snippet: "Snippet",
        rank: 1,
        providerText: "p".repeat(1_000),
      },
      { callId: "search", query: "q" },
    );
    const section = new WebFetchSectionTool({ provider, evidence });
    const pending = executeTool(section, {
      id: "section",
      name: "fetch_web_section",
      arguments: { resultId, query: "article" },
    });

    await fetchRegisteredWebPage({ provider, evidence, webPages }, resultId, "page");
    response.reject(new Error("Failed"));

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-failed", message: "Page fetch failed." },
    });
    expect(evidence.snapshot().evidence[0]?.text).toBe("Direct content");
    expect(await webPages.text(evidenceId)).toBe("Direct content");
  });

  it("downloads again and replaces a stored provider copy with the direct section fetch", async () => {
    const fetchPage = vi
      .fn(async (url: string) => ({
        ok: true as const,
        url,
        finalUrl: url,
        content: "Direct article content",
        contentType: "text/plain",
        truncated: false,
        bytes: 22,
        redirects: [],
      }))
      .mockRejectedValueOnce(new Error("Failed"));
    const provider = { search: vi.fn(), fetchPage };
    const evidence = new ResearchEvidenceRegistry();
    const webPages = fakeChatWebPages();
    const { resultId, evidenceId } = evidence.registerWebResult(
      {
        url: "https://example.com/article",
        title: "A",
        snippet: "Snippet",
        rank: 1,
        providerText: "p".repeat(1_000),
      },
      { callId: "search", query: "q" },
    );
    const deps = { provider, evidence, webPages };
    await fetchRegisteredWebPage(deps, resultId, "page");
    expect((await webPages.get(evidenceId))?.origin).toBe("search-provider");

    await expect(
      executeTool(new WebFetchSectionTool(deps), {
        id: "section",
        name: "fetch_web_section",
        arguments: { resultId, query: "article" },
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(evidence.snapshot().evidence[0]?.text).toBe("Direct article content");
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(await webPages.text(evidenceId)).toBe("Direct article content");
    expect(await webPages.get(evidenceId)).not.toHaveProperty("origin");
  });
});

describe("fetching a chat's stored web pages", () => {
  const url = "https://example.com/article";
  const dayMs = 24 * 60 * 60 * 1_000;

  function setup() {
    const evidence = new ResearchEvidenceRegistry();
    const registered = evidence.registerWebResult(
      { url, title: "Article", snippet: "snippet", rank: 1 },
      { callId: "search", query: "article" },
    );
    const fetchPage = vi.fn(async () => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: "New text",
      contentType: "text/plain",
      bytes: 8,
      truncated: false,
      redirects: [],
    }));
    const webPages = fakeChatWebPages();
    const deps = { evidence, webPages, provider: { search: vi.fn(), fetchPage } };
    const storeFoundPage = (truncated: boolean) =>
      webPages.save({
        evidenceId: registered.evidenceId,
        url,
        finalUrl: "https://example.com/archived",
        title: "Article",
        snippet: "snippet",
        contentType: "text/plain",
        text: "Stored text",
        version: pageFingerprint("Stored text"),
        truncated,
        status: "found",
      });
    return { deps, fetchPage, registered, storeFoundPage, webPages };
  }

  afterEach(() => vi.useRealTimers());

  it.each([
    {
      elapsed: dayMs - 1,
      downloads: 0,
      text: "Stored text",
      finalUrl: "https://example.com/archived",
    },
    { elapsed: dayMs, downloads: 1, text: "New text", finalUrl: url },
  ])(
    "downloads $downloads time(s) when the stored copy is $elapsed ms old",
    async ({ elapsed, downloads, text, finalUrl }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const start = Date.UTC(2026, 0, 1);
      vi.setSystemTime(start);
      const { deps, fetchPage, registered, storeFoundPage, webPages } = setup();
      await storeFoundPage(false);
      vi.setSystemTime(start + elapsed);

      const result = await executeTool(new WebFetchUrlTool(deps), {
        id: "fetch",
        name: "fetch_url",
        arguments: { url },
      });

      expect(result).toMatchObject({ ok: true, value: { content: text, finalUrl } });
      expect(fetchPage).toHaveBeenCalledTimes(downloads);
      expect(await webPages.get(registered.evidenceId)).toMatchObject({ status: "read" });
    },
  );

  it("downloads a truncated page that was only found", async () => {
    const { deps, fetchPage, registered, storeFoundPage } = setup();
    await storeFoundPage(true);

    const result = await fetchRegisteredWebPage(deps, registered.resultId, "read");

    expect(result).toMatchObject({ ok: true, value: { content: "New text", truncated: false } });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("reuses a truncated direct copy saved by the download it waited for", async () => {
    const { deps, fetchPage, registered, storeFoundPage, webPages } = setup();
    const pending = deferred<ChatWebSavedDownload>();
    webPages.track(registered.evidenceId, pending.promise);

    const reading = fetchRegisteredWebPage(deps, registered.resultId, "read");
    expect(fetchPage).not.toHaveBeenCalled();
    const saved = await storeFoundPage(true);
    pending.resolve(saved!);

    await expect(reading).resolves.toMatchObject({
      ok: true,
      value: { content: "Stored text", truncated: true },
    });
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("retries through the provider when the download it waited for failed over an older truncated copy", async () => {
    const { deps, fetchPage, registered, storeFoundPage } = setup();
    await storeFoundPage(true);
    const started = deferred<void>();
    const failure = deferred<never>();
    fetchPage.mockImplementationOnce(() => {
      started.resolve();
      return failure.promise;
    });

    const first = fetchRegisteredWebPage(deps, registered.resultId, "first");
    await started.promise;
    const waiting = fetchRegisteredWebPage(deps, registered.resultId, "waiting");
    failure.reject(new Error("Offline."));

    await expect(first).resolves.toMatchObject({ ok: false, error: { code: "web-fetch-failed" } });
    await expect(waiting).resolves.toMatchObject({
      ok: true,
      value: { content: "New text", truncated: false },
    });
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("shares a download through its save and returns once the page is embedded", async () => {
    const { deps, fetchPage, registered, webPages } = setup();
    const saveStarted = deferred<void>();
    const allowSave = deferred<void>();
    const embedding = deferred<void>();
    const save = webPages.save;
    vi.spyOn(webPages, "save").mockImplementation(async (page) => {
      saveStarted.resolve();
      await allowSave.promise;
      return save(page);
    });
    const embed = vi.spyOn(webPages, "embed").mockReturnValue(embedding.promise);
    let answered = false;

    const first = fetchRegisteredWebPage(deps, registered.resultId, "first");
    await saveStarted.promise;
    const second = fetchRegisteredWebPage(deps, registered.resultId, "second");
    await settle();
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(webPages.pending(registered.evidenceId)).toBeDefined();
    allowSave.resolve();
    void first.then(() => {
      answered = true;
    });
    await settle();
    expect(answered).toBe(false);
    embedding.resolve();

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ ok: true }),
      expect.objectContaining({ ok: true }),
    ]);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith(
      registered.evidenceId,
      undefined,
      expect.objectContaining({ url }),
    );
  });

  it("reads a merely queued page immediately and bounds waiting for an active owner", async () => {
    const { deps, fetchPage, registered, webPages } = setup();
    const active = deferred<void>();
    const queued = deferred<void>();
    webPages.track(registered.evidenceId, active.promise);
    webPages.expect(queued.promise);

    await expect(
      runPastDeadline(15_000, () => fetchRegisteredWebPage(deps, registered.resultId, "waiting")),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-timeout", message: "Page fetch timed out." },
    });
    expect(fetchPage).not.toHaveBeenCalled();
    expect(webPages.pending(registered.evidenceId)).toBe(active.promise);

    const stop = new AbortController();
    const waiting = fetchRegisteredWebPage(
      deps,
      registered.resultId,
      "stopping",
      undefined,
      undefined,
      stop.signal,
    );
    stop.abort();
    await expect(waiting).resolves.toMatchObject({
      ok: false,
      error: { code: "web-fetch-cancelled", message: "Page fetch was cancelled." },
    });
    expect(fetchPage).not.toHaveBeenCalled();

    active.resolve();
    await active.promise;
    await expect(
      fetchRegisteredWebPage(deps, registered.resultId, "queued"),
    ).resolves.toMatchObject({
      ok: true,
      value: { content: "New text" },
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    queued.resolve();
  });

  it("returns the fetched page when storage declines it", async () => {
    const { deps, registered, webPages } = setup();
    vi.spyOn(webPages, "save").mockResolvedValue(undefined);
    const embed = vi.spyOn(webPages, "embed");

    const result = await fetchRegisteredWebPage(deps, registered.resultId, "fetch");
    expect(result).toMatchObject({ ok: true, value: { content: "New text" } });
    expect(embed).not.toHaveBeenCalled();
  });
});

describe("WebFetchResearchTool download budget", () => {
  it("passes a smaller per-page byte ceiling and a shorter timeout as the batch grows", async () => {
    async function optionsFor(pageCount: number): Promise<WebPageFetchOptions> {
      const seen: WebPageFetchOptions[] = [];
      const fetchPage: SearchProvider["fetchPage"] = async (url, options) => {
        const { maxResponseBytes, timeoutMs, totalTimeoutMs } = options ?? {};
        seen.push({ maxResponseBytes, timeoutMs, totalTimeoutMs });
        return {
          ok: true as const,
          url,
          finalUrl: url,
          content: "text",
          contentType: "text/html",
          bytes: 10,
          truncated: false,
          redirects: [],
        };
      };
      const provider: SearchProvider = { search: vi.fn(), fetchPage };
      let handle = 0;
      const evidence = new ResearchEvidenceRegistry({
        createHandle: () => `handle-${(handle += 1)}`,
      });
      const resultIds = Array.from(
        { length: pageCount },
        (_, index) =>
          evidence.registerWebResult(
            { url: `https://example.com/page-${index}`, title: "t", snippet: "s", rank: index + 1 },
            { callId: "search", query: "q" },
          ).resultId,
      );
      const tool = new WebFetchResearchTool({ provider, evidence });

      await executeTool(tool, { id: "fetch", name: "fetch_web_page", arguments: { resultIds } });

      return seen[0];
    }

    expect(await optionsFor(1)).toEqual({
      maxResponseBytes: 4_194_304,
      timeoutMs: DEFAULT_FETCH_OPTIONS.timeoutMs,
    });
    const batch = {
      timeoutMs: BATCH_ATTEMPT_TIMEOUT_MS,
      totalTimeoutMs: BATCH_PAGE_TIMEOUT_MS,
    };
    expect(await optionsFor(2)).toMatchObject(batch);
    expect(await optionsFor(8)).toEqual({ maxResponseBytes: 1_310_720, ...batch });
  });
});

describe("WebFetchResearchTool cancellation", () => {
  it("passes the abort signal to every fetch and does not upgrade evidence after cancellation", async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | undefined> = [];
    const provider: SearchProvider = {
      search: vi.fn(),
      fetchPage: vi.fn(async (url, options) => {
        seenSignals.push(options?.signal);
        controller.abort();
        return {
          ok: true as const,
          url,
          finalUrl: url,
          content: "late content",
          contentType: "text/html",
          bytes: 12,
          truncated: false,
          redirects: [],
        };
      }),
    };
    const evidence = new ResearchEvidenceRegistry({ maxOpenedWebPages: 1 });
    const resultId = evidence.registerWebResult(
      {
        url: "https://example.com/page",
        title: "t",
        snippet: "s",
        rank: 1,
        providerText: "a".repeat(1_000),
      },
      { callId: "search", query: "q" },
    ).resultId;
    const tool = new WebFetchResearchTool({ provider, evidence });

    const execution = await executeTool(
      tool,
      { id: "fetch", name: "fetch_web_page", arguments: { resultIds: [resultId] } },
      { signal: controller.signal },
    );

    expect(seenSignals).toEqual([controller.signal]);
    expect(execution).toMatchObject({
      ok: true,
      value: { pages: [{ ok: false, error: { code: "web-fetch-cancelled" } }] },
    });
    expect(evidence.snapshot().evidence[0]?.source).toMatchObject({ wasContentFetched: false });
    expect(evidence.remainingWebCapacity()).toBe(1);
  });

  it.each(["throws", "returns failure"])(
    "classifies cancellation before a provider that %s",
    async (behavior) => {
      const controller = new AbortController();
      const evidence = new ResearchEvidenceRegistry();
      const resultId = evidence.registerWebResult(
        { url: "https://example.com/page", title: "t", snippet: "s", rank: 1 },
        { callId: "search", query: "q" },
      ).resultId;
      const provider: SearchProvider = {
        search: vi.fn(),
        fetchPage: vi.fn(async () => {
          controller.abort();
          if (behavior === "throws") throw new DOMException("aborted", "AbortError");
          return {
            ok: false as const,
            error: { code: "web-fetch-timeout", message: "timeout", retryable: true },
          };
        }),
      };

      const execution = await fetchRegisteredWebPage(
        { provider, evidence },
        resultId,
        "fetch",
        undefined,
        undefined,
        controller.signal,
      );

      expect(execution).toMatchObject({
        ok: false,
        error: { code: "web-fetch-cancelled", retryable: false },
      });
    },
  );
});
