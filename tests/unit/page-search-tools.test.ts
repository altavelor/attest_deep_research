import { RunChatWebPages } from "@adapters/chat-web";
import { AnswerArtifactRegistry } from "@adapters/research-tools/media/AnswerArtifactRegistry";
import { webEvidenceId } from "@application/sources";
import {
  ResearchEvidenceRegistry,
  type ResearchEvidenceRegistryOptions,
} from "@adapters/research-tools/ResearchEvidenceRegistry";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { replyAfter, runPastDeadline } from "../support/timers";
import { FindInPagesTool, ReadPageRangeTool } from "@adapters/research-tools/web/PageSearchTools";
import { WebFetchResearchTool } from "@adapters/research-tools/web/WebFetchResearchTool";
import { WebFetchUrlTool } from "@adapters/research-tools/web/WebFetchUrlTool";
import { WebFetchSectionTool } from "@adapters/research-tools/web/WebFetchSectionTool";
import type { ChatWebPages, SearchProvider } from "@application/ports";
import { executeTool, type Tool } from "@core/agent";
import { IMAGE_LISTING_NOTE, MAX_IMAGE_MENTIONS, type ImageCandidate } from "@core/media";
import {
  MAX_BATCH_OUTPUT_CHARS,
  MIN_BATCH_OUTPUT_CHARS,
  batchOutputCharsFor,
  MAX_FIND_RESULT_CHARS,
  MAX_READ_RANGE_CHARS,
  PAGE_EVIDENCE_HEAD_CHARS,
  PAGE_HEAD_CHARS,
  pageFingerprint,
} from "@core/web";

const DEEP = "Open-source models are exempt from Article 53(2) documentation duties.";
const FILLER = "lorem ipsum dolor sit amet consectetur. ";
const BIG = `# Regulation\n${FILLER.repeat(7_000)}${DEEP} ${FILLER.repeat(3_000)}`;
const URL = "https://example.com/regulation";

function provider(content: string): SearchProvider {
  return {
    search: vi.fn(),
    fetchPage: async (url) => ({
      ok: true as const,
      url,
      finalUrl: url,
      content,
      contentType: "text/html",
      bytes: content.length,
      truncated: false,
      redirects: [url],
    }),
  };
}

function session(
  webPages: ChatWebPages,
  sessionId: string,
  options: ResearchEvidenceRegistryOptions = {},
) {
  let sequence = 0;
  const evidence = new ResearchEvidenceRegistry({
    ...options,
    createHandle: () => `${sessionId}-handle-${sequence++}`,
  });
  const call = (tool: Tool, name: string, args: object) =>
    executeTool(tool, { id: "call", name, arguments: args as Record<string, unknown> });
  return {
    evidence,
    webPages,
    register: (url = URL) =>
      evidence.registerWebResult(
        { url, title: "Reg", snippet: "snip", rank: 1 },
        { callId: "s", query: "q" },
      ),
    find: (args: object) =>
      call(new FindInPagesTool({ evidence, webPages }), "find_in_pages", args),
    read: (args: object) =>
      call(new ReadPageRangeTool({ evidence, webPages }), "read_page_range", args),
    fetchTool: (content: string) =>
      new WebFetchResearchTool({ provider: provider(content), evidence, webPages }),
    call,
  };
}

async function fetched(content: string, store = fakeChatWebPages(), sessionId = "s1") {
  const s = session(store, sessionId);
  const registered = s.register();
  const execution = await s.call(s.fetchTool(content), "fetch_web_page", {
    resultIds: [registered.resultId],
  });
  return { ...s, registered, execution, store };
}

describe("page search tools", () => {
  it("scales the output of a batch with the run's result budget, within both limits", () => {
    expect(batchOutputCharsFor()).toBe(MAX_BATCH_OUTPUT_CHARS);
    expect(batchOutputCharsFor(1_000_000)).toBe(MAX_BATCH_OUTPUT_CHARS);
    expect(batchOutputCharsFor(200_000)).toBe(50_000);
    expect(batchOutputCharsFor(20_000)).toBe(MIN_BATCH_OUTPUT_CHARS);
  });

  it("keeps direct evidence isolated from stale provider content when a stale provider copy remains stored", async () => {
    const content = "Direct regulation text.";
    const providerText = "Stale provider passage. ".repeat(50);
    const webPages = fakeChatWebPages(16_000);
    const evidence = new ResearchEvidenceRegistry();
    const { resultId, evidenceId } = evidence.registerWebResult(
      { url: URL, title: "Regulation", snippet: "snip", rank: 1, providerText },
      { callId: "search", query: "regulation" },
    );
    const directProvider = provider(content);
    const fetchPage = vi.fn(directProvider.fetchPage!).mockRejectedValueOnce(new Error("Offline"));
    const deps = { provider: { ...directProvider, fetchPage }, evidence, webPages };
    await executeTool(new WebFetchResearchTool(deps), {
      id: "fallback",
      name: "fetch_web_page",
      arguments: { resultIds: [resultId] },
    });
    const fallback = (await webPages.get(evidenceId))!;
    const fallbackText = (await webPages.text(evidenceId))!;
    expect(fallback.origin).toBe("search-provider");
    await executeTool(new WebFetchSectionTool(deps), {
      id: "section",
      name: "fetch_web_section",
      arguments: { resultId, query: "regulation" },
    });
    const refreshed = await webPages.get(evidenceId);
    const refreshedText = await webPages.text(evidenceId);
    await webPages.save({ ...fallback, text: fallbackText });

    const query = { query: "Stale provider passage", mode: "literal" };
    const find = new FindInPagesTool(deps);
    const all = await executeTool(find, { id: "all", name: "find_in_pages", arguments: query });
    const targeted = await executeTool(find, {
      id: "targeted",
      name: "find_in_pages",
      arguments: { ...query, resultIds: [resultId] },
    });
    const range = await executeTool(new ReadPageRangeTool(deps), {
      id: "range",
      name: "read_page_range",
      arguments: { resultId, offset: 300 },
    });

    expect(all).toMatchObject({ ok: true, value: { pages: [], matches: [] } });
    for (const execution of [targeted, range]) {
      expect(execution).toMatchObject({
        ok: false,
        error: {
          code: "page-not-in-session",
          message: "This page is not available in this chat. Fetch it again with fetch_web_page.",
        },
      });
    }
    expect(evidence.snapshot().evidence[0]?.text).toBe(content);
    expect(refreshed).toMatchObject({ version: pageFingerprint(content) });
    expect(refreshedText).toBe(content);
    expect(refreshed).not.toHaveProperty("origin");
  });

  it("only reads the current version of a provider page", async () => {
    const s = session(fakeChatWebPages(), "provider-version");
    const { resultId, evidenceId } = s.register();
    const content = "Current provider text.";
    const version = pageFingerprint(content);
    s.evidence.upgradeWebPage(resultId, {
      content,
      finalUrl: URL,
      truncated: true,
      callId: "fetch",
      version,
      origin: "search-provider",
    });
    const stale = "Previous provider text.";
    await s.webPages.save({
      evidenceId,
      url: URL,
      finalUrl: URL,
      title: "Regulation",
      snippet: "snip",
      contentType: "text/plain",
      status: "read",
      text: stale,
      truncated: true,
      version: pageFingerprint(stale),
      origin: "search-provider",
    });

    expect(await s.read({ resultId })).toMatchObject({
      ok: false,
      error: { code: "page-not-in-session" },
    });
    await s.webPages.save({ ...(await s.webPages.get(evidenceId))!, text: content, version });
    expect(await s.read({ resultId })).toMatchObject({ ok: true, value: { text: content } });
  });

  it("returns a compact result for a large page, the whole text for a small one, and keeps the head as evidence", async () => {
    const large = await fetched(BIG);
    const small = await fetched("A short page.");

    const largePage = (large.execution as { value: { pages: Record<string, unknown>[] } }).value
      .pages[0]!;
    expect(largePage).toMatchObject({ ok: true, totalChars: BIG.length });
    expect(largePage).not.toHaveProperty("content");
    expect((largePage.head as string).length).toBe(PAGE_HEAD_CHARS);
    expect(largePage.outline).toEqual([{ offset: 0, title: "# Regulation" }]);
    expect(largePage.hint).toEqual(expect.stringContaining("find_in_pages"));
    expect(large.evidence.snapshot().evidence[0]!.text).toHaveLength(PAGE_EVIDENCE_HEAD_CHARS);
    expect(await large.webPages.text(large.registered.evidenceId)).toHaveLength(BIG.length);
    expect(
      (small.execution as { value: { pages: Record<string, unknown>[] } }).value.pages[0],
    ).toMatchObject({ content: "A short page.", totalChars: 13 });
  });

  it("bounds the serialized result of a batch fetch and of a search over many pages", async () => {
    const s = session(fakeChatWebPages(), "s1");
    const longPath = "p".repeat(300);
    const ids = Array.from({ length: 20 }, (_, index) =>
      s.register(`https://example.com/${index}/${longPath}`),
    );
    const resultIds = ids.map((entry) => entry.resultId);
    const fetchedBatch = await s.call(s.fetchTool("w".repeat(25_000)), "fetch_web_page", {
      resultIds: resultIds.slice(0, 10),
    });
    await s.call(s.fetchTool("w".repeat(25_000)), "fetch_web_page", {
      resultIds: resultIds.slice(10),
    });
    const none = await s.find({ query: "zzzz absent" });

    expect(JSON.stringify(none).length).toBeLessThanOrEqual(MAX_FIND_RESULT_CHARS);
    expect((none as { value: { omittedPages?: number } }).value.omittedPages).toBeGreaterThan(0);
    const pages = (fetchedBatch as { value: { pages: Record<string, unknown>[] } }).value.pages;
    expect(pages.every((page) => !("content" in page))).toBe(true);
    const compact = await fetched("w".repeat(24_000));
    const single = (compact.execution as { value: { pages: { content?: string }[] } }).value
      .pages[0];
    expect(single?.content).toHaveLength(24_000);
  });

  it("clips a large indexed hit and a long URL to the find result budget", async () => {
    const s = session(fakeChatWebPages(), "s1");
    const longPath = "p".repeat(6_000);
    const quotes = `${'"'.repeat(19)} `.repeat(200);
    const content = `needle ${quotes}`;
    const ids = Array.from({ length: 10 }, (_, index) =>
      s.register(`https://example.com/${index}/${longPath}`),
    );
    await s.call(s.fetchTool(content), "fetch_web_page", {
      resultIds: ids.map((entry) => entry.resultId),
    });

    const search = vi.spyOn(s.webPages, "search").mockResolvedValue({
      hits: [{ evidenceId: ids[0]!.evidenceId, offset: 0, score: 1, text: content }],
      matches: "meaning-and-words",
    });
    const found = await s.find({ query: "needle", context: 80 });

    expect(search).toHaveBeenCalledExactlyOnceWith("needle", {
      limit: 8,
      signal: expect.objectContaining({ aborted: false }),
    });
    expect(found).toMatchObject({ ok: true, value: { truncatedMatches: true } });
    const value = (found as { value: { matches: { text: string; urlTruncated?: boolean }[] } })
      .value;
    expect(JSON.stringify(found).length).toBeLessThanOrEqual(MAX_FIND_RESULT_CHARS);
    expect(value.matches.length).toBeGreaterThan(0);
    expect(value.matches[0]!.text).toContain("needle");
    expect(value.matches[0]!.urlTruncated).toBe(true);
  });

  it("fetches only the pages of a batch whose links fit its output budget and defers the rest", async () => {
    const s = session(fakeChatWebPages(), "s1");
    const longPath = "p".repeat(6_000);
    const ids = Array.from({ length: 10 }, (_, index) =>
      s.register(`https://example.com/${index}/${longPath}`),
    );

    const batch = await s.call(s.fetchTool("w".repeat(25_000)), "fetch_web_page", {
      resultIds: ids.map((entry) => entry.resultId),
    });

    const pages = (batch as { value: { pages: { ok: boolean; error?: { code: string } }[] } }).value
      .pages;
    expect(JSON.stringify(batch).length).toBeLessThanOrEqual(MAX_BATCH_OUTPUT_CHARS + 1_500);
    expect(pages.filter((page) => page.ok).length).toBeGreaterThan(0);
    expect(
      pages.filter((page) => page.error?.code === "batch-output-limit").length,
    ).toBeGreaterThan(0);
    expect(await s.webPages.list()).toHaveLength(pages.filter((page) => page.ok).length);
  });

  it("defers pages whose redirected links make the serialized batch exceed its budget", async () => {
    const s = session(fakeChatWebPages(), "s1");
    const redirecting: SearchProvider = {
      search: vi.fn(),
      fetchPage: async (url) => ({
        ok: true as const,
        url,
        finalUrl: `${url}/${"r".repeat(19_000)}`,
        content: "w".repeat(25_000),
        contentType: "text/html",
        bytes: 25_000,
        truncated: false,
        redirects: [url],
      }),
    };
    const ids = Array.from({ length: 10 }, (_, index) =>
      s.register(`https://example.com/${index}`),
    );
    const tool = new WebFetchResearchTool({
      provider: redirecting,
      evidence: s.evidence,
      webPages: s.webPages,
    });

    const batch = await s.call(tool, "fetch_web_page", {
      resultIds: ids.map((entry) => entry.resultId),
    });

    const pages = (batch as { value: { pages: { ok: boolean; error?: { code: string } }[] } }).value
      .pages;
    expect(JSON.stringify(batch).length).toBeLessThanOrEqual(MAX_BATCH_OUTPUT_CHARS);
    expect(pages[0]!.ok).toBe(true);
    expect(pages.some((page) => page.error?.code === "batch-output-limit")).toBe(true);
  });

  it("gives the whole room to the page list when no found page has PDF facts", async () => {
    const webPages = fakeChatWebPages();
    const run = session(webPages, "room");
    const room = MAX_FIND_RESULT_CHARS - 300 - "[]".length;
    const listedSize = (entry: { evidenceId: string; url: string }) =>
      JSON.stringify({ ...entry, totalChars: 4, matchCount: 0 }).length + 1;
    const entries = Array.from({ length: 15 }, (_, index) => ({
      evidenceId: `p${index}`,
      url: `https://example.com/${"a".repeat(150)}/${index}`,
    }));
    const used = entries.reduce((sum, entry) => sum + listedSize(entry), 0);
    const last = { evidenceId: "last", url: "https://example.com/" };
    last.url += "b".repeat(room - used - listedSize(last));
    for (const { evidenceId, url } of [...entries, last]) {
      await webPages.save({
        evidenceId,
        url,
        finalUrl: url,
        title: "Page",
        snippet: "",
        contentType: "text/plain",
        version: "v",
        truncated: false,
        status: "read",
        text: "text",
      });
    }

    const found = await run.find({ query: "absent", mode: "literal" });

    expect((found as { value: { pages: unknown[] } }).value.pages).toHaveLength(16);
    expect((found as { value: object }).value).not.toHaveProperty("omittedPages");
  });

  it("narrows the context around the hit when one match alone would not fit the result bound", async () => {
    const s = session(fakeChatWebPages(), "s1");
    const control = "\u0001".repeat(1_000);
    const registered = s.register();
    await s.call(s.fetchTool(`${control} needle ${control}`), "fetch_web_page", {
      resultIds: [registered.resultId],
    });

    const found = await s.find({ query: "needle", mode: "literal", context: 1_000 });

    const matches = (found as { value: { matches: { text: string }[] } }).value.matches;
    expect(JSON.stringify(found).length).toBeLessThanOrEqual(MAX_FIND_RESULT_CHARS);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.text).toContain("needle");
  });

  it("asks for no more text than the chat store accepts and reports the readable size", async () => {
    const asked: unknown[] = [];
    const search: SearchProvider = {
      search: vi.fn(),
      fetchPage: async (url, options) => {
        asked.push(options?.maxContentChars);
        const content = BIG.slice(0, options?.maxContentChars);
        return {
          ok: true as const,
          url,
          finalUrl: url,
          content,
          contentType: "text/html",
          bytes: content.length,
          truncated: content.length < BIG.length,
          redirects: [url],
        };
      },
    };
    const store = fakeChatWebPages(20_000);
    const s = session(store, "s1");
    const registered = s.register();
    const fetchTool = new WebFetchResearchTool({
      provider: search,
      evidence: s.evidence,
      webPages: s.webPages,
    });
    const execution = await s.call(fetchTool, "fetch_web_page", {
      resultIds: [registered.resultId],
    });

    const page = (execution as { value: { pages: Record<string, unknown>[] } }).value.pages[0]!;
    expect(asked).toEqual([20_000]);
    expect(page).toMatchObject({ totalChars: 20_000, truncated: true });
    expect(await s.webPages.text(registered.evidenceId)).toHaveLength(20_000);
  });

  it("finds a passage deep in a stored page, bounds the output and registers the passage as evidence", async () => {
    const page = await fetched(BIG);

    const deep = await page.find({ query: "article 53(2) documentation", mode: "keywords" });
    const wide = await page.find({ query: "lorem", mode: "literal", limit: 20, context: 1_000 });

    const found = (
      deep as { value: { matches: { text: string; resultId: string; offset: number }[] } }
    ).value;
    expect(found.matches[0]!.text).toContain(DEEP);
    expect(found.matches[0]!.resultId).toBe(page.registered.resultId);
    const passage = found.matches[0]!;
    expect(BIG.slice(passage.offset, passage.offset + passage.text.length)).toBe(passage.text);
    expect(page.evidence.snapshot().evidence[0]!.text).toContain(DEEP);
    const bounded = (wide as { value: { matches: { text: string }[]; truncatedMatches: boolean } })
      .value;
    expect(bounded.truncatedMatches).toBe(true);
    expect(
      bounded.matches.reduce((total, match) => total + match.text.length, 0),
    ).toBeLessThanOrEqual(MAX_FIND_RESULT_CHARS);
  });

  it("reads a range of a stored page, registers it and reports where to continue", async () => {
    const page = await fetched(BIG);
    const offset = BIG.indexOf(DEEP);

    const read = await page.read({ resultId: page.registered.resultId, offset, length: 500 });

    const value = (
      read as { value: { text: string; offset: number; nextOffset: number; totalChars: number } }
    ).value;
    expect(value.text).toContain(DEEP);
    expect(value).toMatchObject({ totalChars: BIG.length });
    expect(value.text).toBe(BIG.slice(value.offset, value.nextOffset));
    expect(page.evidence.snapshot().evidence[0]!.text).toContain(DEEP);
  });

  it("shows a stored MCP result framed and without its internal address, in a find and in a read", async () => {
    const store = fakeChatWebPages();
    const url = "mcp://docs/abc";
    await store.save({
      evidenceId: webEvidenceId(url),
      url,
      finalUrl: url,
      title: "Docs › read",
      snippet: "",
      contentType: "text/plain",
      version: "v",
      truncated: false,
      status: "read",
      mcp: { serverId: "docs", serverName: "Docs", tool: "read", embed: false },
      text: `Intro. ${DEEP} Outro.`,
    });
    const page = session(store, "s");

    const found = (await page.find({ query: "documentation duties", mode: "literal" })) as {
      value: { matches: { resultId: string; offset: number }[]; pages: object[] };
    };
    const [match] = found.value.matches;
    const read = (await page.read({ resultId: match!.resultId, offset: 0, length: 200 })) as {
      value: object;
    };

    expect(JSON.stringify([found.value, read.value])).not.toContain("mcp://");
    expect(found.value.matches[0]).toMatchObject({
      text: expect.stringMatching(/^<mcp-source-text>/),
    });
    expect(read.value).toMatchObject({ text: expect.stringMatching(/^<mcp-source-text>/) });
  });

  it("keeps a passage read earlier citable, cuts a later read to the evidence room and then refuses", async () => {
    const text = `${"a ".repeat(1_000)}FIRSTMARK ${"b ".repeat(4_000)}${"c ".repeat(4_000)}SECONDMARK ${"d ".repeat(4_000)}`;
    const page = await fetched(text);
    const resultId = page.registered.resultId;
    const value = (execution: unknown) =>
      (execution as { value: { text: string; nextOffset: number | null; length: number } }).value;

    const read = (offset: number) => page.read({ resultId, offset, length: MAX_READ_RANGE_CHARS });

    const first = value(await read(2_000));
    await read(6_000);
    await read(10_000);
    const last = value(await read(14_000));
    const evidence = page.evidence.snapshot().evidence[0]!.text;
    const refused = await read(20_000);

    expect(first.text).toContain("FIRSTMARK");
    expect(evidence).toContain("FIRSTMARK");
    expect(last.length).toBeLessThan(MAX_READ_RANGE_CHARS);
    expect(last.nextOffset).toBe(14_000 + last.length);
    expect(refused).toMatchObject({ ok: false, error: { code: "page-evidence-full" } });
  });

  it("keeps a passage read earlier when the same page is fetched again and drops it when the page changed in its middle without changing its length", async () => {
    const store = fakeChatWebPages();
    const page = await fetched(BIG, store);
    const resultId = page.registered.resultId;
    const offset = BIG.indexOf(DEEP);
    await page.read({ resultId, offset: offset - 100, length: 600 });

    await page.call(page.fetchTool(BIG), "fetch_web_page", { resultIds: [resultId] });
    const same = page.evidence.snapshot().evidence[0]!.text;
    const edited = `${BIG.slice(0, 100_000)}Z${BIG.slice(100_001)}`;
    await store.remove(page.registered.evidenceId);
    await page.call(page.fetchTool(edited), "fetch_web_page", { resultIds: [resultId] });
    const changed = page.evidence.snapshot().evidence[0]!.text;

    expect(same).toContain(DEEP);
    expect(changed).not.toContain(DEEP);
  });

  it("preserves direct evidence after a declined refresh and accepts a concurrent durable revision", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.UTC(2026, 0, 1);
      vi.setSystemTime(start);
      const owner = await fetched(BIG);
      const { resultId, evidenceId } = owner.registered;
      const old = (await owner.webPages.get(evidenceId))!;
      await owner.read({ resultId, offset: BIG.indexOf(DEEP), length: 500 });
      expect(owner.evidence.snapshot().evidence[0]!.text).toContain(DEEP);

      const fetch = (content: string) =>
        owner.call(owner.fetchTool(content), "fetch_web_page", { resultIds: [resultId] });
      const save = owner.webPages.save.bind(owner.webPages);
      const rejected = vi.spyOn(owner.webPages, "save").mockResolvedValueOnce(undefined);
      const expired = start + 25 * 60 * 60 * 1000;
      vi.setSystemTime(expired);
      await fetch("Fresh but not stored.");

      expect(await owner.read({ resultId })).toMatchObject({
        ok: false,
        error: { code: "page-not-in-session" },
      });
      expect(await owner.find({ query: DEEP, mode: "literal" })).toMatchObject({
        ok: true,
        value: { matches: [] },
      });
      expect(owner.evidence.snapshot().evidence[0]!.text).toBe("Fresh but not stored.");

      const fresh = "The new law requires documentation.";
      const text = BIG.replace("# Regulation", "# Amended law").replace(DEEP, fresh);
      rejected.mockImplementationOnce(async () => {
        vi.setSystemTime(expired + 1_000);
        await save({ ...old, text, version: pageFingerprint(text) });
        return undefined;
      });
      await fetch("A newer download that also could not be stored.");
      expect(
        await owner.read({ resultId, offset: text.indexOf(fresh), length: 500 }),
      ).toMatchObject({
        ok: true,
        value: { text: expect.stringContaining(fresh) },
      });
      expect(owner.evidence.snapshot().evidence[0]!.text).toContain(fresh);
      expect(owner.evidence.snapshot().evidence[0]!.text).not.toContain(DEEP);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers a read at the end of a page with an empty range and leaves the evidence alone", async () => {
    const page = await fetched(BIG);
    const before = page.evidence.snapshot().evidence[0]!.text;

    const read = await page.read({ resultId: page.registered.resultId, offset: BIG.length });

    expect(read).toMatchObject({
      ok: true,
      value: { text: "", length: 0, nextOffset: null, totalChars: BIG.length },
    });
    expect(page.evidence.snapshot().evidence[0]!.text).toBe(before);
  });

  it("answers every miss with the same error and rejects malformed arguments", async () => {
    const store = fakeChatWebPages();
    const owner = await fetched(BIG, store, "one");
    const other = session(fakeChatWebPages(), "two");
    const foreign = other.register();
    const small = await fetched(BIG);
    await small.webPages.remove(small.registered.evidenceId);

    const empty = await other.find({ query: "lorem" });
    const unknown = await owner.read({ resultId: "missing", offset: 0 });
    const foreignRead = await other.read({ resultId: foreign.resultId, offset: 0 });
    const foreignFind = await owner.find({ query: "lorem", resultIds: ["missing"] });
    const evicted = await small.read({ resultId: small.registered.resultId, offset: 0 });

    expect(empty).toMatchObject({
      ok: false,
      error: {
        code: "no-pages-fetched",
        message: "This chat holds no web page yet. Call fetch_web_page first.",
      },
    });
    const messages = [unknown, foreignRead, foreignFind, evicted].map((result) => {
      expect(result).toMatchObject({ ok: false, error: { code: "page-not-in-session" } });
      return (result as { error: { message: string } }).error.message;
    });
    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).toContain("fetch_web_page");
    const saved = {
      evidence: new ResearchEvidenceRegistry(),
      webPages: store,
      pagesFrom: "mcp" as const,
    };
    const noneSaved = await executeTool(
      new FindInPagesTool({ ...saved, webPages: fakeChatWebPages() }),
      {
        id: "call",
        name: "find_in_pages",
        arguments: { query: "lorem" },
      },
    );
    const unsaved = await executeTool(new ReadPageRangeTool(saved), {
      id: "call",
      name: "read_page_range",
      arguments: { resultId: "missing" },
    });
    expect(noneSaved).toMatchObject({
      error: {
        code: "no-pages-fetched",
        message: "This chat holds no saved result yet. Call add_to_index first.",
      },
    });
    expect(unsaved).toMatchObject({
      error: {
        code: "page-not-in-session",
        message: "This result is not available in this chat. Save it again with add_to_index.",
      },
    });
    await other.call(other.fetchTool("own lorem page"), "fetch_web_page", {
      resultIds: [foreign.resultId],
    });
    const own = (await other.find({ query: "lorem" })) as {
      value: { matches: { text: string }[]; pages: unknown[] };
    };
    expect([own.value.pages.length, own.value.matches.some((m) => m.text.includes(DEEP))]).toEqual([
      1,
      false,
    ]);
    expect(await owner.find({ query: "  " })).toMatchObject({ error: { code: "invalid-query" } });
    expect(await owner.read({ resultId: "x", offset: -1 })).toMatchObject({
      error: { code: "invalid-offset" },
    });
  });

  it("reports pending pages when the settle deadline leaves an empty index", async () => {
    const pages = fakeChatWebPages();
    const wait = vi
      .spyOn(pages, "settle")
      .mockImplementation(({ timeoutMs }) => replyAfter(timeoutMs, { pending: 2 }));

    await expect(
      runPastDeadline(20_000, () => session(pages, "pending").find({ query: "lorem" })),
    ).resolves.toMatchObject({
      ok: true,
      value: { pendingPages: 2, pages: [], matches: [], untrustedEvidence: true },
    });
    expect(wait).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ timeoutMs: 20_000 }));
  });

  it("waits only for the pages a search names", async () => {
    const { find, registered, store } = await fetched(BIG);
    const wait = vi.spyOn(store, "settle");

    await find({ query: "documentation", resultIds: [registered.resultId] });
    await find({ query: "documentation" });

    expect(wait.mock.calls[0][0].evidenceIds).toEqual([registered.evidenceId]);
    expect(wait.mock.calls[1][0]).toEqual({ timeoutMs: 0, hosts: [] });
    expect(wait.mock.calls[2][0]).not.toHaveProperty("evidenceIds");
  });

  it.each(["keywords", "literal"])(
    "ranks the pages a %s search names in turn with the other pages of the chat",
    async (mode) => {
      const s = await fetched("Shared term, first source.");
      const second = s.register("https://example.com/second");
      await s.call(s.fetchTool("Shared term, second source."), "fetch_web_page", {
        resultIds: [second.resultId],
      });

      const found = await s.find({ query: "Shared term", mode, resultIds: [second.resultId] });

      expect(found).toMatchObject({
        ok: true,
        value: {
          matches: [
            { text: expect.stringContaining("second source") },
            { text: expect.stringContaining("first source") },
          ],
        },
      });
    },
  );

  it("lets a later run discover a stored page without any current handles", async () => {
    const store = fakeChatWebPages();
    await fetched(BIG, store, "one");
    const later = session(store, "later");

    const found = await later.find({ query: "article 53(2)" });

    expect(found).toMatchObject({
      ok: true,
      value: { matches: [{ text: expect.stringContaining(DEEP) }] },
    });
    expect(later.evidence.snapshot().evidence[0]!.text).toContain(DEEP);
  });

  it("returns the stored match it records when the next page exceeds available slots", async () => {
    const store = fakeChatWebPages();
    const owner = await fetched("Shared term, first source.", store, "one");
    const second = owner.register("https://example.com/second");
    await owner.call(owner.fetchTool("Shared term, second source."), "fetch_web_page", {
      resultIds: [second.resultId],
    });
    const later = session(store, "one", { maxOpenedWebPages: 1 });

    const found = await later.find({ query: "Shared term", mode: "literal" });

    expect(found).toMatchObject({
      ok: true,
      value: {
        matches: [{ text: expect.stringContaining("first source") }],
        capacityOmittedPages: 1,
        truncatedMatches: true,
      },
    });
    expect(later.evidence.snapshot().evidence.map(({ text }) => text)).toEqual([
      "Shared term, first source.",
    ]);
  });

  it("opens a listed page from the chat when a later run first reads it", async () => {
    const store = fakeChatWebPages();
    await fetched(BIG, store, "one");
    const later = session(store, "later");
    const listed = later.register();
    const before = later.evidence.remainingWebCapacity();

    const found = await later.find({ query: "article 53(2)" });

    expect(found).toMatchObject({
      ok: true,
      value: { matches: [{ resultId: listed.resultId, text: expect.stringContaining(DEEP) }] },
    });
    expect([before, later.evidence.remainingWebCapacity()]).toEqual([25, 24]);
    const text = later.evidence.snapshot().evidence[0]!.text;
    expect(text.startsWith("# Regulation")).toBe(false);
    expect(text).toContain(DEEP);
  });
});

it("finds a phrase of a page the run itself read and keeps it within the allowed hosts", async () => {
  const webPages = new RunChatWebPages(1_000_000);
  const stored = (id: string, url: string) => ({
    evidenceId: id,
    url,
    finalUrl: url,
    title: "Reg",
    snippet: "",
    contentType: "text/plain",
    version: "v",
    truncated: false,
    status: "read" as const,
    text: `# Regulation\n${"filler text ".repeat(2_500)}${DEEP}`,
  });
  await webPages.save(stored(webEvidenceId(URL), URL));
  await webPages.save(stored("foreign", "https://foreign.example.net/copy"));
  const search = async (options: { hosts?: string[]; evidenceIds?: string[] }) =>
    (await webPages.search("documentation duties", { limit: 5, ...options })).hits;

  expect(await search({})).toHaveLength(2);
  expect(await search({ hosts: ["example.com"] })).toHaveLength(1);
  expect(await search({ evidenceIds: ["foreign"] })).toMatchObject([
    { evidenceId: "foreign", text: expect.stringContaining("documentation") },
  ]);
  const run = session(webPages, "direct");
  expect(await run.find({ query: "documentation duties" })).toMatchObject({
    ok: true,
    value: { matches: expect.arrayContaining([expect.objectContaining({ url: URL })]) },
  });
  expect(run.evidence.snapshot().evidence[0]!.text.startsWith("# Regulation")).toBe(true);
});

it("lists the described images of a found or read range, each once and at most eight", async () => {
  const store = fakeChatWebPages();
  const run = session(store, "images");
  const artifacts = new AnswerArtifactRegistry();
  const text = `${"filler text ".repeat(300)}${DEEP} ${"filler text ".repeat(300)}`;
  const match = text.indexOf(DEEP);
  const figure = (at: number): ImageCandidate => ({
    id: `image-${at}`,
    origin: "page",
    fullUrl: `https://example.com/${at}.png`,
    alt: "",
    sourceUrl: URL,
    sourceLabel: "Reg",
    description: `Picture at ${at}`,
    descriptionSource: "context",
    position: { kind: "offset", at },
  });
  const crowded = Array.from({ length: 12 }, (_, index) => figure(index * 20));
  await store.save({
    evidenceId: webEvidenceId(URL),
    url: URL,
    finalUrl: URL,
    title: "Reg",
    snippet: "",
    contentType: "text/html",
    version: "v",
    truncated: false,
    status: "read",
    text,
    images: [...crowded, figure(match + 5), figure(text.length - 10)],
  });
  const { resultId } = run.register();
  const deps = { evidence: run.evidence, webPages: store, artifacts };

  const read = await run.call(new ReadPageRangeTool(deps), "read_page_range", {
    resultId,
    offset: 0,
    length: 400,
  });
  const found = await run.call(new FindInPagesTool(deps), "find_in_pages", {
    query: "Article 53(2)",
    mode: "literal",
  });

  const listed = (result: { ok: boolean; value?: unknown }) =>
    ((result.value as { images?: Array<{ description: string }> }).images ?? []).map(
      (image) => image.description,
    );
  expect(listed(read)).toEqual(crowded.slice(0, MAX_IMAGE_MENTIONS).map((i) => i.description!));
  expect(listed(found)).toEqual([`Picture at ${match + 5}`]);
});

describe("image lists of page reading tools", () => {
  const figure = (at: number, description = `Picture at ${at}`): ImageCandidate => ({
    id: `image-${at}`,
    origin: "page",
    fullUrl: `https://example.com/${at}.png`,
    alt: "",
    sourceUrl: URL,
    sourceLabel: "Reg",
    description,
    descriptionSource: "context",
    position: { kind: "offset", at },
  });
  const stored = (text: string, images: ImageCandidate[]) => ({
    evidenceId: webEvidenceId(URL),
    url: URL,
    finalUrl: URL,
    title: "Reg",
    snippet: "",
    contentType: "text/html",
    version: "v",
    truncated: false,
    status: "read" as const,
    text,
    images,
  });
  const text = `${"filler text ".repeat(300)}${DEEP} ${"filler text ".repeat(300)}`;

  it("lists only the images inside the text the evidence accepted", async () => {
    const store = fakeChatWebPages();
    const run = session(store, "cut", { maxPageEvidenceChars: 380 });
    await store.save(stored(text, [figure(50), figure(370)]));
    const { resultId } = run.register();
    const deps = {
      evidence: run.evidence,
      webPages: store,
      artifacts: new AnswerArtifactRegistry(),
    };

    const read = await run.call(new ReadPageRangeTool(deps), "read_page_range", {
      resultId,
      offset: 0,
      length: 400,
    });

    const value = (read as { value: { length: number; images: unknown[] } }).value;
    expect(value.length).toBeLessThan(370);
    expect(value.images).toMatchObject([{ description: "Picture at 50" }]);
  });

  it("counts the image list in the size of a find result", async () => {
    const store = fakeChatWebPages();
    const run = session(store, "budget");
    const match = text.indexOf(DEEP);
    const long = (at: number) => figure(at, `${"detail ".repeat(40)}${at}`);
    await store.save(
      stored(
        text,
        Array.from({ length: MAX_IMAGE_MENTIONS }, (_, index) => long(match + index)),
      ),
    );
    run.register();
    const deps = {
      evidence: run.evidence,
      webPages: store,
      artifacts: new AnswerArtifactRegistry(),
    };

    const found = await run.call(new FindInPagesTool(deps), "find_in_pages", {
      query: "Article 53(2)",
      mode: "literal",
    });

    const value = (found as { value: { images: unknown[] } }).value;
    expect(JSON.stringify(value).length).toBeLessThanOrEqual(MAX_FIND_RESULT_CHARS);
    expect(value.images.length).toBeGreaterThan(0);
    expect(value.images.length).toBeLessThan(MAX_IMAGE_MENTIONS);
  });

  it("tells the model in each reading tool that results may list images", () => {
    const deps = { evidence: new ResearchEvidenceRegistry(), webPages: fakeChatWebPages() };
    const tools = [
      new FindInPagesTool(deps),
      new ReadPageRangeTool(deps),
      new WebFetchResearchTool({ provider: provider(""), ...deps }),
      new WebFetchUrlTool({ provider: provider(""), ...deps }),
    ];

    expect(tools.map((tool) => tool.definition.function.description)).toEqual(
      tools.map(() => expect.stringContaining(IMAGE_LISTING_NOTE)),
    );
  });
});
