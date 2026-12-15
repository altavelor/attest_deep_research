import { deferred } from "../support/subAgentSessions";
import { eventually, settle } from "../support/async";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { fetchRegisteredWebPage } from "@adapters/research-tools/web/fetchRegisteredWebPage";
import { page, setupChatWebPages } from "../support/chatWebPages";
import { PAGE_LOAD_TIMEOUT_MS } from "@core/web";
import { FindInPagesTool, ReadPageRangeTool } from "@adapters/research-tools/web/PageSearchTools";
import { webEvidenceId } from "@application/sources";
import { executeTool } from "@core/agent";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import type { ChatWebPages, SearchProvider } from "@application/ports";
import { SubAgentRunner } from "@application/use-cases/research/sub-agent/SubAgentRunner";
import { SubAgentExecutionAdapter } from "@application/use-cases/sub-agent/executionAdapter";
import type { SubAgentExecutionRequest } from "@application/ports/subAgent";
import {
  admitSubAgentEvidence,
  parseSubAgentChildEvidence,
  type SubAgentSourcePolicy,
} from "@core/research";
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
  reviewCitations = false,
) {
  return new SubAgentRunner({
    toolsetFactory: createResearchToolRegistry,
    searchProvider: provider,
    modelRound,
    model: "m",
  }).run({
    task: "What does Article 53(2) say?",
    resources,
    ...(reviewCitations ? { reviewCitations } : {}),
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
      pageToolSet: "full",
    },
  });
}

function indexedRun(content: string) {
  const configured = setupChatWebPages();
  configured.settings.embedding!.chunkSize = 2_000;
  configured.settings.embedding!.batchSize = 100;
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
  const { tools, evidence } = createResearchToolRegistry({
    availability: {
      searchMode: "webOnly",
      noteAccess: false,
      activeFileAccess: false,
      retrieverAvailable: false,
      webProviderAvailable: true,
      noteMutationAccess: false,
    },
    searchProvider: provider,
    webPages: configured.pages,
  });
  const call = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    tools.execute({ id: name, name, arguments: args }, signal ? { signal } : {});
  return {
    ...configured,
    evidence,
    call,
    load: async (signal?: AbortSignal) => {
      const loaded = await call("load_web_pages", { urls: [URL] }, signal);
      return (loaded as { value: { pages: Record<string, unknown>[] } }).value.pages[0]!;
    },
  };
}

describe("reading a page through the chat index", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["long", BIG],
    ["short", `# Regulation\n${DEEP}`],
  ])("lists only the outline of a %s page and finds its passage by search", async (_, content) => {
    const run = indexedRun(content);

    const loaded = await run.load();

    expect(loaded).toMatchObject({
      ok: true,
      status: "ready",
      totalChars: content.length,
      outline: [expect.objectContaining({ title: "# Regulation" })],
    });
    expect(JSON.stringify(loaded)).not.toContain("exempt from Article");
    expect(run.evidence.remainingWebCapacity()).toBe(24);
    vi.mocked(run.client.embed).mockRejectedValue(new Error("Query embedding failed"));
    const found = await run.call("search_index", { query: "documentation duties", limit: 1 });
    const { chunkId } = (found as { value: { results: { chunkId: string }[] } }).value.results[0]!;
    expect(await run.call("read_index_chunk", { chunkId })).toMatchObject({
      ok: true,
      value: { chunks: [{ text: expect.stringContaining(DEEP) }] },
    });
  });

  it("finds a word of a page that cannot be embedded", async () => {
    const run = indexedRun(BIG);
    vi.mocked(run.client.embed).mockRejectedValue(new Error("Page embedding failed"));

    const loaded = await run.load();

    expect(loaded).toMatchObject({ ok: true, status: "words-only" });
    expect(JSON.stringify(loaded)).not.toContain("exempt from Article");
    expect(await run.call("search_index", { query: "documentation", limit: 1 })).toMatchObject({
      ok: true,
      value: { results: [{ snippet: expect.stringContaining("documentation") }] },
    });
    await run.pages.remove(webEvidenceId(URL));
    expect(await run.load()).toMatchObject({ ok: true, status: "words-only" });
    expect(await run.pages.get(webEvidenceId(URL))).toMatchObject({ status: "found" });
  });

  it.each(["processing", "cancelled"])(
    "stops waiting for a slow embedder when the call is %s",
    async (end) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const run = indexedRun(`# Regulation\n${DEEP}`);
      const indexing = deferred<void>();
      const blocked = deferred<{ embeddings: number[][]; model: string }>();
      vi.mocked(run.client.embed).mockImplementation(async () => {
        indexing.resolve();
        return blocked.promise;
      });
      const stop = new AbortController();
      let answered = false;
      const loading = run.load(stop.signal).finally(() => (answered = true));
      await indexing.promise;
      await vi.advanceTimersByTimeAsync(PAGE_LOAD_TIMEOUT_MS - 1);
      expect(answered).toBe(false);
      if (end === "processing") await vi.advanceTimersByTimeAsync(1);
      else stop.abort();

      expect(await loading).toMatchObject(
        end === "processing"
          ? { ok: true, status: "processing" }
          : { ok: false, error: { code: "web-fetch-cancelled" } },
      );
      blocked.resolve({ model: "model-a", embeddings: [[1, 0]] });
      if (end !== "processing") return;
      await eventually(async () =>
        expect(await run.pages.get(webEvidenceId(URL))).toMatchObject({ state: "indexed" }),
      );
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
    const first = scripted(() => [call("1", "load_web_pages", { urls: [URL, REDIRECT, INBOUND] })]);
    await runner(first, pages, provider);

    expect(first.requests[0]!.messages[0]!.content).toContain(
      "Vault index is OFF: search_index and the other index tools cover only the web pages loaded",
    );

    const afterLoad = lastToolMessage(first.requests[1]!);
    expect(afterLoad).toContain("search_index");
    expect(afterLoad.length).toBeLessThan(6_000);
    const chunkIdOf = (message: string) => /"chunkId":"([^"]+)"/u.exec(message)?.[1] ?? "";
    let chunkId = "";
    const later = scripted((request) => {
      chunkId ||= chunkIdOf(lastToolMessage(request));
      return [
        call("1", "search_index", { query: "article documentation", limit: 1 }),
        call("2", "read_index_chunk", { chunkId }),
        {
          items: [{ type: "text", text: `${DEEP} [${evidenceIdOf(lastToolMessage(request))}]` }],
          stopReason: "complete",
        },
      ];
    });
    const laterRun = await runner(later, pages, provider);

    expect(lastToolMessage(later.requests[1]!)).toContain('"usedKeywordFallback":true');
    const afterRead = lastToolMessage(later.requests[2]!);
    expect(afterRead).toContain(DEEP);
    const cited = evidenceIdOf(afterRead);
    expect(laterRun.answerText).toContain(`[${cited}]`);
    expect(laterRun.snapshot.evidence.find((chunk) => chunk.id === cited)?.text).toContain(DEEP);
    expect(laterRun.telemetry?.searchCalls).toBe(0);
    expect(fetchPage).toHaveBeenCalledTimes(3);

    const restricted = scripted(() => [
      call("1", "search_index", { query: "documentation" }),
      call("2", "load_web_pages", { urls: [URL] }),
      call("3", "list_index_sources", {}),
      call("4", "find_in_index", { pattern: "lorem", mode: "literal", countOnly: true }),
      call("5", "read_index_chunk", { chunkId }),
      call("6", "load_web_pages", { urls: [REDIRECT] }),
    ]);
    await runner(restricted, pages, provider, ["allowed.example.com"]);

    expect(lastToolMessage(restricted.requests[1]!)).toContain('"results":[]');
    expect(lastToolMessage(restricted.requests[2]!)).toContain("web-fetch-resource-restricted");
    expect(lastToolMessage(restricted.requests[3]!)).toContain('"items":[]');
    expect(lastToolMessage(restricted.requests[4]!)).toContain('"count":0');
    expect(lastToolMessage(restricted.requests[5]!)).toContain("page-not-in-session");
    expect(lastToolMessage(restricted.requests[6]!)).toContain("web-fetch-resource-restricted");
    expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([URL, REDIRECT, INBOUND, REDIRECT]);
  });

  it("asks an indexed run to open and read its unread citations with the index tools", async () => {
    const modelRound = scripted(() => [
      call("1", "search_web", { query: "eu", limit: 3 }),
      { items: [{ type: "text", text: `${DEEP} [url:${URL}]` }], stopReason: "complete" },
    ]);
    const provider: SearchProvider = {
      search: async (query) => [{ source: webSource(URL), rank: 1, query }],
      fetchPage: vi.fn(),
    };

    await runner(modelRound, setupChatWebPages().pages, provider, undefined, true);

    expect(modelRound.requests[2]!.messages.at(-1)!.content).toContain(
      "Load each with load_web_pages",
    );
  });

  it("hands the parent the evidence of a page a sub-agent loaded and read", async () => {
    const { pages, settings } = setupChatWebPages();
    settings.embedding = null;
    const provider: SearchProvider = {
      search: async () => [],
      fetchPage: async (url) => ({
        ok: true,
        url,
        finalUrl: url,
        content: DEEP,
        contentType: "text/plain",
        bytes: DEEP.length,
        truncated: false,
        redirects: [],
      }),
    };
    const modelRound = scripted((request) => [
      call("1", "load_web_pages", { urls: [URL] }),
      call("2", "search_index", { query: "documentation duties" }),
      {
        items: [{ type: "text", text: `${DEEP} [${evidenceIdOf(lastToolMessage(request))}]` }],
        stopReason: "complete",
      },
    ]);
    const phases: string[] = [];
    const adapter = new SubAgentExecutionAdapter({
      selectModel: () => ({
        model: { profileId: "p", providerId: "x", modelId: "m", label: "M" },
        modelRound,
      }),
      createRunner: (round) =>
        new SubAgentRunner({
          toolsetFactory: createResearchToolRegistry,
          searchProvider: provider,
          modelRound: round,
          model: "m",
        }),
      toolContext: () => ({
        availability: {
          searchMode: "webOnly",
          noteAccess: false,
          activeFileAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: true,
          noteMutationAccess: false,
        },
        searchProvider: provider,
        webPages: pages,
      }),
      now: () => new Date(0),
    });

    const request = {
      runId: "run-1",
      task: "What does Article 53(2) say?",
      resources: [],
      limits: { maxRounds: 8, maxResultChars: 20_000, maxSearches: 2 },
      priorContext: { priorEvidenceItems: [] },
      signal: new AbortController().signal,
      onObservation: (observation: Parameters<SubAgentExecutionRequest["onObservation"]>[0]) => {
        if (observation.type === "phase") phases.push(observation.phase);
      },
    } as unknown as SubAgentExecutionRequest;
    const result = await adapter.run(request);

    const items = result.evidence.map((item) => parseSubAgentChildEvidence(item, (url) => url)!);
    const policy = { indexScope: "none", contextPaths: [] } as unknown as SubAgentSourcePolicy;
    expect(admitSubAgentEvidence(items, [], policy, result.answerText).admitted).toMatchObject([
      { tool: "fetch_web_page", text: DEEP, source: { url: URL, wasContentFetched: true } },
    ]);
    expect(phases).toContain("Reading sources…");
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
