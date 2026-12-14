import { deferred } from "../support/subAgentSessions";
import { settle } from "../support/async";
import { RunChatWebPages } from "@adapters/chat-web";
import { WebSource } from "@adapters/research-tools/web/WebSource";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { fetchRegisteredWebPage } from "@adapters/research-tools/web/fetchRegisteredWebPage";
import { page, setupChatWebPages } from "../support/chatWebPages";
import { TASK_INDEX_TIMEOUT_MS } from "@core/web";
import { FindInPagesTool, ReadPageRangeTool } from "@adapters/research-tools/web/PageSearchTools";
import { webEvidenceId } from "@application/sources";
import { executeTool } from "@core/agent";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import type { ChatWebPages, SearchProvider } from "@application/ports";
import { createSearchResultReader, indexingSearchProvider } from "@application/web";
import { ConcurrencyLimiter } from "@shared";
import { SubAgentRunner } from "@application/use-cases/research/sub-agent/SubAgentRunner";
import type { ModelRoundProvider, ModelRoundRequest, ModelRoundResult } from "@core/agent";
import { webSource } from "../support/factories";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const URL = "https://example.com/regulation";
const REDIRECT = "https://allowed.example.com/redirect";
const INBOUND = "https://foreign.example.com/inbound";
const DEEP = "Open-source models are exempt from Article 53(2) documentation duties.";
const FILLER = "lorem ipsum dolor sit amet consectetur. ";
const BIG = `# Regulation\n${FILLER.repeat(1_100)}${DEEP} ${FILLER.repeat(300)}`;

function call(id: string, name: string, args: Record<string, unknown>): ModelRoundResult {
  return {
    items: [{ type: "toolCall", call: { id, name, arguments: args } }],
    stopReason: "tool_calls",
  };
}

function lastToolMessage(request: ModelRoundRequest): string {
  return String(
    [...request.messages].reverse().find((message) => message.role === "tool")?.content,
  );
}

function evidenceIdOf(message: string): string {
  return /"evidenceId":"([^"]+)"/u.exec(message)?.[1] ?? "";
}

function scripted(
  steps: (request: ModelRoundRequest) => ModelRoundResult[],
): ModelRoundProvider & { requests: ModelRoundRequest[] } {
  const requests: ModelRoundRequest[] = [];
  return {
    requests,
    listModels: async () => ["m"],
    runRound: async (request) => {
      requests.push({ ...request, messages: [...request.messages] });
      return (
        steps(request)[requests.length - 1] ?? {
          items: [{ type: "text", text: "Done." }],
          stopReason: "complete",
        }
      );
    },
  };
}

function runner(
  modelRound: ModelRoundProvider,
  webPages: ChatWebPages,
  provider: SearchProvider,
  resources?: string[],
) {
  return new SubAgentRunner({
    toolsetFactory: createResearchToolRegistry,
    searchProvider: provider,
    modelRound,
    model: "m",
  }).run({
    task: "What does Article 53(2) say?",
    resources,
    toolContext: {
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
        noteMutationAccess: false,
      },
      searchProvider: provider,
      webPages,
    },
  });
}

function indexedRead(content: string) {
  const configured = setupChatWebPages();
  configured.settings.embedding!.chunkSize = 2_000;
  configured.settings.embedding!.batchSize = 100;
  const evidence = new ResearchEvidenceRegistry();
  const { resultId } = evidence.registerWebResult(
    { url: URL, title: "Regulation", snippet: "", rank: 1 },
    { callId: "search", query: "regulation" },
  );
  const provider: SearchProvider = {
    search: async () => [],
    fetchPage: async (url) => ({
      ok: true,
      url,
      finalUrl: url,
      content,
      contentType: "text/plain",
      bytes: content.length,
      truncated: false,
      redirects: [],
    }),
  };
  const { pages } = configured;
  return {
    ...configured,
    evidence,
    provider,
    resultId,
    fetch: (signal?: AbortSignal) =>
      fetchRegisteredWebPage(
        { evidence, provider, webPages: pages },
        resultId,
        "fetch",
        undefined,
        undefined,
        signal,
      ),
  };
}

describe("reading a page through the chat index", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["long", BIG],
    ["short", `# Regulation\n${DEEP}`],
  ])("shows only the outline of a %s page and finds its passage by search", async (_, content) => {
    const run = indexedRead(content);

    const fetched = await run.fetch();

    expect(fetched).toMatchObject({
      ok: true,
      value: {
        totalChars: content.length,
        outline: [expect.objectContaining({ title: "# Regulation" })],
        hint: expect.stringContaining("find_in_pages"),
      },
    });
    expect(JSON.stringify(fetched)).not.toContain("exempt from Article");
    expect(fetched.ok && fetched.value).not.toHaveProperty("head");
    expect(fetched.ok && fetched.value).not.toHaveProperty("content");
    expect(run.evidence.remainingWebCapacity()).toBe(24);
    const found = await executeTool(
      new FindInPagesTool({ evidence: run.evidence, webPages: run.pages }),
      { id: "find", name: "find_in_pages", arguments: { query: "documentation duties" } },
    );
    expect(found).toMatchObject({
      ok: true,
      value: {
        matches: expect.arrayContaining([
          expect.objectContaining({ text: expect.stringContaining(DEEP) }),
        ]),
      },
    });
    expect(run.evidence.snapshot().evidence[0]!.text).toContain(DEEP);
  });

  it("returns the text of a page that cannot be embedded", async () => {
    const run = indexedRead(BIG);
    vi.mocked(run.client.embed).mockRejectedValue(new Error("Page embedding failed"));

    expect(await run.fetch()).toMatchObject({
      ok: true,
      value: { head: expect.stringContaining("lorem"), hint: expect.stringContaining("Large") },
    });
  });

  it.each(["deadline", "cancelled"])(
    "stops waiting for an embedder that ignores abort at %s",
    async (end) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const run = indexedRead(BIG);
      const indexing = deferred<void>();
      const blocked = deferred<{ embeddings: number[][]; model: string }>();
      vi.mocked(run.client.embed).mockImplementation(async () => {
        indexing.resolve();
        return blocked.promise;
      });
      const stop = new AbortController();
      const fetching = run.fetch(stop.signal);
      await indexing.promise;
      if (end === "deadline") await vi.advanceTimersByTimeAsync(TASK_INDEX_TIMEOUT_MS);
      else stop.abort();

      expect(await fetching).toMatchObject(
        end === "deadline"
          ? { ok: true, value: { head: expect.stringContaining("lorem") } }
          : { ok: false, error: { code: "web-fetch-cancelled" } },
      );
      blocked.resolve({ model: "model-a", embeddings: [] });
    },
  );
});

describe("page search in a shared chat", () => {
  afterEach(() => vi.useRealTimers());

  it("finds and cites an earlier turn's page without downloading it and hides hosts outside a child policy", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 1, 1));
    const { pages, settings, client } = setupChatWebPages();
    settings.embedding!.chunkSize = 2_000;
    vi.mocked(client.embed).mockRejectedValue(new Error("Unavailable"));
    const fetchPage = vi.fn(async (url: string) => ({
      ok: true as const,
      url,
      finalUrl: url === REDIRECT ? URL : url === INBOUND ? REDIRECT : url,
      content: BIG,
      contentType: "text/plain",
      bytes: BIG.length,
      truncated: false,
      redirects: [url],
    }));
    const provider: SearchProvider = {
      search: async (query) =>
        [URL, REDIRECT, INBOUND].map((url, i) => ({ source: webSource(url), rank: i + 1, query })),
      fetchPage,
    };
    const first = scripted(() => [
      call("1", "fetch_url", { url: URL }),
      call("2", "fetch_url", { url: REDIRECT }),
      call("3", "fetch_url", { url: INBOUND }),
    ]);
    await runner(first, pages, provider);

    const afterFetch = lastToolMessage(first.requests[1]!);
    expect(afterFetch).toContain("find_in_pages");
    expect(afterFetch.length).toBeLessThan(6_000);
    const later = scripted((request) => {
      const resultId = /"resultId":"([^"]+)"/u.exec(lastToolMessage(request))?.[1] ?? "";
      const offset = Number(/"offset":(\d+)/u.exec(lastToolMessage(request))?.[1] ?? 0);
      return [
        call("1", "find_in_pages", { query: "article documentation", limit: 1 }),
        call("2", "read_page_range", {
          resultId,
          offset: Math.max(0, offset - 200),
          length: 4_000,
        }),
        {
          items: [{ type: "text", text: `${DEEP} [${evidenceIdOf(lastToolMessage(request))}]` }],
          stopReason: "complete",
        },
      ];
    });
    const laterRun = await runner(later, pages, provider);

    const afterFind = lastToolMessage(later.requests[1]!);
    expect(afterFind).toContain("Only exact words were matched.");
    expect(afterFind).toContain(DEEP);
    const afterRead = lastToolMessage(later.requests[2]!);
    expect(afterRead).toContain(DEEP);
    const cited = evidenceIdOf(afterRead);
    expect(laterRun.answerText).toContain(`[${cited}]`);
    expect(laterRun.snapshot.evidence.find((chunk) => chunk.id === cited)?.text).toContain(DEEP);
    expect(fetchPage).toHaveBeenCalledTimes(3);

    const restricted = scripted((request) => {
      const resultId = /"resultId":"([^"]+)"/u.exec(lastToolMessage(request))?.[1] ?? "";
      return [
        call("1", "find_in_pages", { query: "documentation" }),
        call("2", "fetch_url", { url: URL }),
        call("3", "search_web", { query: "eu", limit: 3 }),
        call("4", "read_page_range", { resultId, offset: 0 }),
        call("5", "fetch_url", { url: REDIRECT }),
      ];
    });
    await runner(restricted, pages, provider, ["allowed.example.com"]);

    expect(lastToolMessage(restricted.requests[1]!)).toContain("no-pages-fetched");
    expect(lastToolMessage(restricted.requests[2]!)).toContain("web-fetch-resource-restricted");
    expect(lastToolMessage(restricted.requests[4]!)).toContain("page-not-in-session");
    expect(lastToolMessage(restricted.requests[5]!)).toContain("web-fetch-resource-restricted");
    expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([URL, REDIRECT, INBOUND, REDIRECT]);
  });

  it("finds and cites a search result the model never explicitly opened", async () => {
    const { pages, client } = setupChatWebPages();
    const embeddingStarted = deferred<void>();
    const embedding = deferred<never>();
    vi.mocked(client.embed)
      .mockRejectedValue(new Error("Offline"))
      .mockImplementationOnce(() => {
        embeddingStarted.resolve();
        return embedding.promise;
      });
    const fetch = vi.fn(async (url: string) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content: BIG,
      contentType: "text/plain",
      bytes: BIG.length,
      truncated: false,
      redirects: [],
    }));
    const readResults = createSearchResultReader({
      pages,
      fetch,
      limiter: new ConcurrencyLimiter(1),
      now: Date.now,
      stop: new AbortController().signal,
    });
    const provider = indexingSearchProvider(
      {
        search: async (query) =>
          [URL, "https://example.net/"].map((url, i) => ({
            source: webSource(url),
            rank: i + 1,
            query,
          })),
      },
      readResults,
    );
    const model = scripted(() => [
      call("1", "search_web", { query: "regulation" }),
      call("2", "find_in_pages", {
        query: "Article 53(2) documentation",
        mode: "literal",
        limit: 1,
      }),
    ]);

    const running = runner(model, pages, provider, ["example.com"]);
    await embeddingStarted.promise;
    expect(await pages.settle({ timeoutMs: 0 })).toEqual({ pending: 1 });
    embedding.reject(new Error("Offline"));
    const run = await running;
    const searchDefinition = model.requests[0]?.tools?.find(
      ({ function: tool }) => tool.name === "search_web",
    );
    expect(searchDefinition?.function.description).toContain("find_in_pages");
    expect(lastToolMessage(model.requests[1]!)).toContain(URL);
    const afterFind = lastToolMessage(model.requests[2]!);
    expect(afterFind).toContain(DEEP);
    expect(run.snapshot.evidence.find(({ id }) => id === evidenceIdOf(afterFind))?.text).toContain(
      DEEP,
    );
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([URL]);
  });

  it("cancels requests already waiting at removal and permits a later explicit read", async () => {
    const { pages, settings } = setupChatWebPages();
    settings.embedding = null;
    const evidence = new ResearchEvidenceRegistry();
    const { resultId, evidenceId } = evidence.registerWebResult(
      { url: URL, title: "Regulation", snippet: "", rank: 1 },
      { callId: "search", query: "regulation" },
    );
    const response = {
      ok: true as const,
      url: URL,
      finalUrl: URL,
      content: "New explicit read.",
      contentType: "text/plain",
      bytes: 18,
      truncated: false,
      redirects: [],
    };
    const started = deferred<void>();
    const finishOld = deferred<typeof response>();
    const provider = {
      search: vi.fn(),
      fetchPage: vi
        .fn()
        .mockImplementationOnce(() => {
          started.resolve();
          return finishOld.promise;
        })
        .mockResolvedValue(response),
    };
    const deps = { provider, evidence, webPages: pages };

    const active = fetchRegisteredWebPage(deps, resultId, "active");
    await started.promise;
    const waiting = fetchRegisteredWebPage(deps, resultId, "waiting");
    await settle();
    expect(provider.fetchPage).toHaveBeenCalledTimes(1);

    await pages.remove(evidenceId);
    const cancelled = { ok: false, error: { code: "web-fetch-cancelled" } };
    expect(await waiting).toMatchObject(cancelled);
    finishOld.resolve({ ...response, content: "Removed older download." });
    expect(await active).toMatchObject(cancelled);
    expect(await pages.get(evidenceId)).toBeUndefined();
    expect(provider.fetchPage).toHaveBeenCalledTimes(1);

    expect(await fetchRegisteredWebPage(deps, resultId, "new")).toMatchObject({ ok: true });
    expect(await pages.text(evidenceId)).toBe(response.content);
    expect(provider.fetchPage).toHaveBeenCalledTimes(2);
  });

  it("keeps a download started before removal from replacing a new explicit read", async () => {
    const { pages, settings } = setupChatWebPages();
    settings.embedding = null;
    const evidence = new ResearchEvidenceRegistry();
    const { resultId, evidenceId } = evidence.registerWebResult(
      { url: URL, title: "Regulation", snippet: "", rank: 1 },
      { callId: "search", query: "regulation" },
    );
    const response = (content: string) => ({
      ok: true as const,
      url: URL,
      finalUrl: URL,
      content,
      contentType: "text/plain",
      bytes: content.length,
      truncated: false,
      redirects: [],
    });
    const started = deferred<void>();
    const finishOld = deferred<ReturnType<typeof response>>();
    const provider = {
      search: vi.fn(),
      fetchPage: vi
        .fn()
        .mockImplementationOnce(() => {
          started.resolve();
          return finishOld.promise;
        })
        .mockResolvedValue(response("New explicit read.")),
    };
    const deps = { provider, evidence, webPages: pages };

    const old = fetchRegisteredWebPage(deps, resultId, "old");
    await started.promise;
    await pages.remove(evidenceId);
    await fetchRegisteredWebPage(deps, resultId, "new");
    finishOld.resolve(response("Removed older download."));
    await expect(old).resolves.toMatchObject({ ok: false, error: { code: "web-fetch-cancelled" } });

    expect(await pages.text(evidenceId)).toBe("New explicit read.");
    expect(provider.fetchPage).toHaveBeenCalledTimes(2);
  });
});

it("persists read status and use time only for pages whose passages the tools return", async () => {
  const { pages, settings, reopen } = setupChatWebPages();
  settings.embedding = null;
  const directUrl = "https://example.com/direct";
  const found = await pages.save(page(webEvidenceId(URL), { url: URL, finalUrl: URL, text: DEEP }));
  const range = await pages.save(
    page(webEvidenceId(directUrl), {
      url: directUrl,
      finalUrl: directUrl,
      text: "General definitions only.",
    }),
  );
  const evidence = new ResearchEvidenceRegistry();
  const deps = { evidence, webPages: pages, hosts: ["example.com"] };
  const direct = evidence.registerWebResult(
    { url: directUrl, title: "Definitions", snippet: "", rank: 1 },
    { callId: "source", query: "definitions" },
  );
  expect(
    await executeTool(new FindInPagesTool(deps), {
      id: "find",
      name: "find_in_pages",
      arguments: { query: "documentation", mode: "literal" },
    }),
  ).toMatchObject({ ok: true, value: { matches: [{ evidenceId: found!.evidenceId }] } });
  expect(await pages.get(range!.evidenceId)).toMatchObject({
    status: "found",
    usedAt: range!.usedAt,
  });

  expect(
    await executeTool(new ReadPageRangeTool(deps), {
      id: "range",
      name: "read_page_range",
      arguments: { resultId: direct.resultId },
    }),
  ).toMatchObject({ ok: true, value: { text: "General definitions only." } });

  const restored = reopen().open("chat-1");
  for (const original of [found!, range!]) {
    const read = await restored.get(original.evidenceId);
    expect(read?.status).toBe("read");
    expect(read!.usedAt > original.usedAt).toBe(true);
  }
});

async function importedReading(read: string, stored: string) {
  const { pages, settings } = setupChatWebPages();
  settings.embedding = null;
  const child = new ResearchEvidenceRegistry();
  const registration = { url: URL, title: "Regulation", snippet: "", rank: 1 };
  const call = { callId: "child", query: "duties", fetch: true };
  const { resultId } = child.registerWebResult(registration, call);
  child.upgradeWebPage(resultId, {
    content: read,
    finalUrl: URL,
    truncated: false,
    callId: "child",
    version: "child-version",
  });
  child.addWebPassages(resultId, [{ offset: 30_000, text: stored.slice(30_000, 30_060) }], "child");
  await pages.save(page(webEvidenceId(URL), { url: URL, finalUrl: URL, text: stored }));
  const evidence = new ResearchEvidenceRegistry();
  evidence.importRegisteredSnapshot(child.snapshot());
  const registered = evidence.registerWebResult(registration, {
    callId: "parent",
    query: "duties",
  });
  const range = await executeTool(new ReadPageRangeTool({ evidence, webPages: pages }), {
    id: "range",
    name: "read_page_range",
    arguments: { resultId: registered.resultId, offset: 32_000, length: 200 },
  });
  return { evidence, range, pages };
}

it("keeps a sub-agent's reading when the chat holds a different copy", async () => {
  const { evidence, range } = await importedReading("The newer download.", "old ".repeat(10_000));
  expect(range).toMatchObject({ ok: false, error: { code: "page-not-in-session" } });
  expect(evidence.snapshot().evidence[0]!.text).toContain("The newer download.");
});

it("extends a sub-agent's reading of the stored copy without losing its passages", async () => {
  const stored = Array.from({ length: 5_000 }, (_, index) => `word${index}`).join(" ");
  const { evidence, range, pages } = await importedReading(stored.slice(0, 100), stored);
  expect(range).toMatchObject({ ok: true });
  const { text } = evidence.snapshot().evidence[0]!;
  expect(text).toContain(stored.slice(30_000, 30_060));
  expect(text).toContain(stored.slice(32_020, 32_100));

  const current = (await pages.get(webEvidenceId(URL)))!;
  const other = { ...current, version: "other" };
  const refresh = { allowRefresh: true };
  expect(evidence.canReadStoredPage(other, refresh)).toBe(false);
  expect(
    evidence.canReadStoredPage({ ...other, fetchedAt: "2027-01-01T00:00:00.000Z" }, refresh),
  ).toBe(true);
});

it("offers no task and only as much outline as its share when pages are read through the index", async () => {
  const sections = Array.from({ length: 30 }, (_, index) => `# Section ${index}\n${FILLER}`);
  const run = indexedRead(sections.join("\n"));
  const properties = (webPages: ChatWebPages) =>
    new WebSource({ provider: run.provider, evidence: run.evidence, webPages })
      .tools()
      .filter((tool) => ["fetch_web_page", "fetch_url"].includes(tool.definition.function.name))
      .map((tool) => Object.keys(tool.definition.function.parameters.properties as object));

  expect(properties(run.pages)).toEqual([["resultIds"], ["url"]]);
  expect(properties(new RunChatWebPages(1_000))).toEqual([
    ["resultIds", "task"],
    ["url", "task"],
  ]);
  const narrow = await fetchRegisteredWebPage(
    { evidence: run.evidence, provider: run.provider, webPages: run.pages },
    run.resultId,
    "narrow",
    undefined,
    undefined,
    undefined,
    900,
  );
  expect(narrow.ok && narrow.value.outline!.length).toBeGreaterThan(0);
  expect(narrow.ok && narrow.value.outline!.length).toBeLessThan(30);
  expect(JSON.stringify(narrow.ok && narrow.value).length).toBeLessThanOrEqual(900);
});
