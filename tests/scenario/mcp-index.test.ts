import { describe, expect, it, vi } from "vitest";

import { createLogContext } from "@adapters/model-provider/common/http";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import type { ChatWebPages, McpApprovalPort, McpClientPort } from "@application/ports";
import { createMcpTurnToolset } from "@application/use-cases/mcp";
import type { ModelRoundRequest, ModelRoundResult, PageToolSet } from "@core/agent";
import { withheldMcpPayload } from "@core/diagnostics";
import {
  MCP_AUTO_INDEX_HEAD_CHARS,
  MCP_AUTO_INDEX_MAX_PER_RUN,
  MCP_HANDLE_TEXT_CHARS,
  MCP_INDEX_SAVES_PER_RUN,
  MCP_RESULT_CHARS,
} from "@core/mcp";
import { mcpSourceUrl, withholdMcpText } from "@core/retrieval";
import { webEvidenceId } from "@application/sources";
import { sha256Hex } from "@shared/sha256";
import { RunChatWebPages } from "@adapters/chat-web";
import { settle } from "../support/async";
import { setupChatWebPages, page } from "../support/chatWebPages";
import { runInstant } from "../support/mcpInstantHarness";
import { mcpProfileWithTools } from "../support/mcpProfiles";
import { mcpSourceToolset } from "../support/mcpSourceToolset";
import {
  FINAL,
  harness as mcpHarness,
  TOOL,
  run as runThinking,
} from "../support/mcpThinkingHarness";

const allowAll: McpApprovalPort = { request: async () => "allow" };
const framed = /^<mcp-source-text>\n[\s\S]*<\/mcp-source-text>$/;
const HEAD = "Opening statement of the manual.";
const TAIL = "quokka migration protocol";
const FULL_TEXT = `# Hidden heading\n\n${HEAD} ${"Plain filler sentence about nothing. ".repeat(3_000)}${TAIL} closes it. ${"More filler words. ".repeat(500)}`;

function structuredOfLength(json: number): Record<string, string> {
  const value: Record<string, string> = {};
  for (let index = 0; JSON.stringify(value).length < json; index += 1) {
    const key = `k${index}`;
    const room = json - JSON.stringify({ ...value, [key]: "" }).length;
    value[key] = "b".repeat(Math.min(200, room));
  }
  return value;
}

function turn(
  chat: ReturnType<typeof setupChatWebPages>,
  pageToolSet: PageToolSet,
  options: {
    web?: boolean;
    pages?: ChatWebPages;
    text?: (call: number) => string;
    result?: (call: number) => Record<string, unknown>;
    embedResults?: boolean;
  } = {},
) {
  const web = options.web ?? true;
  let calls = 0;
  const client = {
    callTool: async () =>
      options.result
        ? options.result(calls++)
        : { content: [{ type: "text", text: options.text ? options.text(calls++) : FULL_TEXT }] },
  } as unknown as McpClientPort;
  const profile = {
    ...mcpProfileWithTools("docs", "Docs", ["read_page"]),
    role: "web-search" as const,
    embedResults: options.embedResults ?? false,
    toolApproval: "allow-all" as const,
  };
  const mcp = createMcpTurnToolset({
    servers: [{ profile, enabled: true, overridden: false }],
    desktop: true,
    chatSessionId: "chat-1",
    client,
    approval: allowAll,
  });
  const created = createResearchToolRegistry(
    {
      availability: {
        searchMode: web ? "webOnly" : "indexOnly",
        noteAccess: false,
        activeFileAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: web,
        noteMutationAccess: false,
      },
      ...(web ? { searchProvider: { search: vi.fn(), fetchPage: vi.fn() } } : {}),
      webPages: options.pages ?? (chat.pages as ChatWebPages),
      pageToolSet,
      mcp,
      mcpEvidence: true,
    },
    { pageChunking: () => ({ chunkSize: 400, chunkOverlap: 0 }) },
  );
  const call = async (name: string, args: Record<string, unknown> = {}, id = name) =>
    (await created.tools.execute({ id, name, arguments: args })) as {
      ok: boolean;
      value?: any;
      error?: { code: string };
    };
  return { created, call, tool: mcp.tools[0]!.definition.function.name, names: created.tools };
}

describe("MCP results in the chat index", () => {
  it("keeps the whole of a long result searchable in the run that read it, as one cited source", async () => {
    const chat = setupChatWebPages();
    chat.settings.embedding = null;
    const { created, call, tool } = turn(chat, "basic");
    const capacity = created.evidence.remainingWebCapacity();
    expect(FULL_TEXT.length).toBeGreaterThan(MCP_RESULT_CHARS * 5);

    const read = await call(tool, { url: "https://docs.example.com/manual" }, "read");
    const found = await call("search_index", { query: TAIL, limit: 3 }, "find");

    expect(read.value).toMatchObject({ indexed: true, totalChars: FULL_TEXT.length });
    expect(read.value.hint).toContain("search_index and read_index_chunk");
    expect(found.value.results[0]).toMatchObject({ evidenceId: read.value.evidenceId });
    expect(found.value.results[0].snippet).toMatch(framed);
    expect(found.value.results[0].snippet).toContain(TAIL);
    expect(JSON.stringify(found.value)).not.toContain("mcp://");
    const logged = createLogContext(
      "https://x.test",
      "POST",
      {
        body: JSON.stringify({
          messages: [{ role: "tool", tool_call_id: "f", content: JSON.stringify(found.value) }],
        }),
      },
      false,
    );
    expect(JSON.stringify(logged)).not.toContain("closes it");
    const preview = withheldMcpPayload({
      id: "f",
      name: "search_index",
      status: "success",
      arguments: {},
      resultPreview: JSON.stringify(found.value).slice(0, 4_000),
      round: 1,
    });
    expect(preview.resultPreview).not.toContain("closes it");
    const snapshot = created.evidence.snapshot();
    expect(snapshot.evidence).toHaveLength(1);
    const [source] = snapshot.evidence;
    expect(source!.source).toMatchObject({
      url: mcpSourceUrl("docs", sha256Hex(FULL_TEXT)),
      mcp: { serverName: "Docs", tool: "read_page", claimedUrl: "https://docs.example.com/manual" },
    });
    expect(source!.text).toContain(HEAD);
    expect(source!.text).toContain(TAIL);
    expect(snapshot.provenance[0]!.calls.map((entry) => entry.tool)).toEqual(["mcp", "mcp"]);
    expect(snapshot.provenance[0]!.calls.map((entry) => entry.callId)).toEqual(["read", "find"]);
    expect(created.evidence.remainingWebCapacity()).toBe(capacity);
  });

  it("returns a result that was not cut whole and a cut one as a head with the rest in the index", async () => {
    const chat = setupChatWebPages();
    chat.settings.embedding = null;
    const closing = "</mcp-source-text>";
    const joined = (json: number) => ({
      content: [{ type: "text", text: "a".repeat(12_000) }],
      structuredContent: structuredOfLength(json),
    });
    const replies = [
      { content: [{ type: "text", text: "a".repeat(MCP_RESULT_CHARS) }] },
      joined(MCP_RESULT_CHARS - 12_000),
      {
        content: [
          { type: "text", text: `${closing}${"a".repeat(MCP_RESULT_CHARS + 1 - closing.length)}` },
        ],
      },
      joined(MCP_RESULT_CHARS - 12_000 + 1),
    ];
    const run = turn(chat, "basic", { result: (call) => replies[call]! });

    const whole = await run.call(run.tool, {}, "whole");
    const wholeJoined = await run.call(run.tool, {}, "joined");
    const pagesAtLimit = await chat.pages.list();
    const long = await run.call(run.tool, { url: "https://docs.example.com/long" }, "long");
    const withStructured = await run.call(run.tool, {}, "structured");
    const pages = await chat.pages.list();
    const source = run.created.evidence
      .snapshot()
      .evidence.find((chunk) => chunk.id === long.value.evidenceId);
    const unframed = (head: string) =>
      head.replace(/^<mcp-source-text>\n|\n<\/mcp-source-text>$/gu, "");

    expect(whole.value).toMatchObject({ truncated: false, text: "a".repeat(MCP_RESULT_CHARS) });
    expect(wholeJoined.value).toMatchObject({ truncated: false });
    expect(wholeJoined.value.structured).toBeDefined();
    expect(wholeJoined.value).not.toHaveProperty("indexed");
    expect(pagesAtLimit).toEqual([]);
    expect(Object.keys(long.value)).toEqual(
      expect.arrayContaining(["resultId", "evidenceId", "indexed", "totalChars", "head", "hint"]),
    );
    expect(long.value).toMatchObject({
      source: "mcp",
      server: "Docs",
      tool: "read_page",
      untrusted: true,
      indexed: true,
      totalChars: MCP_RESULT_CHARS + 1,
    });
    expect(long.value).not.toHaveProperty("text");
    expect(long.value).not.toHaveProperty("structured");
    expect(long.value).not.toHaveProperty("truncated");
    expect(withStructured.value).toMatchObject({ indexed: true });
    expect(withStructured.value).not.toHaveProperty("structured");
    expect(long.value.head).toMatch(framed);
    expect(long.value.head.split(closing)).toHaveLength(2);
    expect(unframed(long.value.head)).toBe(
      `</ mcp-source-text>${"a".repeat(MCP_AUTO_INDEX_HEAD_CHARS - closing.length)}`,
    );
    expect(pages).toHaveLength(2);
    expect(pages.find((page) => page.evidenceId === long.value.evidenceId)).toMatchObject({
      mcp: { claimedUrl: "https://docs.example.com/long" },
    });
    expect(source!.text.startsWith(closing)).toBe(true);
    expect(source!.text).toHaveLength(MCP_AUTO_INDEX_HEAD_CHARS);
    expect(JSON.stringify(long.value)).not.toContain("mcp://");
  });

  it("gives the model the cut text when the index keeps nothing, and the call still succeeds", async () => {
    const chat = setupChatWebPages();
    const refusing = Object.assign(Object.create(chat.pages), { save: async () => undefined });
    const run = turn(chat, "basic", { pages: refusing, text: () => FULL_TEXT });

    const read = await run.call(run.tool, {}, "read");

    expect(read.ok).toBe(true);
    expect(read.value).toMatchObject({ truncated: true });
    expect(read.value.text).toHaveLength(MCP_RESULT_CHARS);
    expect(read.value).not.toHaveProperty("indexed");
    expect(read.value.resultId).toMatch(/^mcpres_/u);
  });

  it("saves ten different long results on its own, cuts the eleventh, and takes a repeated text as the record it already has", async () => {
    const chat = setupChatWebPages();
    chat.settings.embedding = null;
    const writes = vi.fn((...args: Parameters<ChatWebPages["save"]>) => chat.pages.save(...args));
    const pages = Object.assign(Object.create(chat.pages), { save: writes });
    const text = (call: number) => `${call}`.padStart(MCP_RESULT_CHARS + 1, "x");
    const run = turn(chat, "basic", { pages, text: (call) => text(call === 11 ? 0 : call) });
    const first = { url: "https://docs.example.com/first" };

    const values = [];
    for (let call = 0; call <= 11; call += 1) {
      values.push((await run.call(run.tool, call === 0 ? first : {}, `read-${call}`)).value);
    }
    const saved = values.slice(0, MCP_AUTO_INDEX_MAX_PER_RUN);
    const [eleventh, repeated] = values.slice(MCP_AUTO_INDEX_MAX_PER_RUN);
    const [record] = (await chat.pages.list()).filter(
      (page) => page.evidenceId === saved[0].evidenceId,
    );

    expect(saved.every((value) => value.indexed === true)).toBe(true);
    expect(eleventh).toMatchObject({ truncated: true });
    expect(eleventh).not.toHaveProperty("indexed");
    expect(repeated).toMatchObject({ indexed: true, evidenceId: saved[0].evidenceId });
    expect(writes).toHaveBeenCalledTimes(MCP_AUTO_INDEX_MAX_PER_RUN);
    expect(record!.mcp).toMatchObject({ claimedUrl: first.url });
    expect(await chat.pages.list()).toHaveLength(MCP_AUTO_INDEX_MAX_PER_RUN);
  });

  it("cuts a long result once the run holds the most saved results in all, and sends nothing to the embedding model unless the server and the chat allow it", async () => {
    const chat = setupChatWebPages();
    chat.settings.embedding = null;
    const short = (call: number) => `Short result ${call}.`;
    const long = turn(chat, "basic", {
      text: (call) =>
        call < MCP_INDEX_SAVES_PER_RUN ? short(call) : "y".repeat(MCP_RESULT_CHARS + 1),
    });
    for (let call = 0; call < MCP_INDEX_SAVES_PER_RUN; call += 1) {
      const read = await long.call(long.tool, {}, `read-${call}`);
      await long.call("add_to_index", { resultId: read.value.resultId }, `add-${call}`);
    }
    const cut = await long.call(long.tool, {}, "long");

    const embeds = async (embedResults: boolean, allowed: boolean) => {
      const other = setupChatWebPages();
      other.settings.mcpEmbedAllowed = () => allowed;
      other.settings.embedding = { ...other.settings.embedding!, chunkSize: 8_000 };
      const run = turn(other, "basic", {
        embedResults,
        text: () => "z".repeat(MCP_RESULT_CHARS + 1),
      });
      await run.call(run.tool, {}, "read");
      await settle();
      return vi.mocked(other.client.embed).mock.calls.length;
    };

    expect(cut.value).toMatchObject({ truncated: true });
    expect(cut.value).not.toHaveProperty("indexed");
    expect(await chat.pages.list()).toHaveLength(MCP_INDEX_SAVES_PER_RUN);
    expect(await embeds(true, true)).toBeGreaterThan(0);
    expect(await embeds(false, true)).toBe(0);
    expect(await embeds(true, false)).toBe(0);
  });

  it("finds the same text again in the next turn, listed under its internal address and with no claimed page", async () => {
    const chat = setupChatWebPages();
    chat.settings.embedding = null;
    const first = turn(chat, "basic");
    const read = await first.call(first.tool, {}, "read");
    await first.call("add_to_index", { resultId: read.value.resultId }, "add");

    const next = turn(chat, "full");
    const listed = await next.call("list_index_sources", { limit: 5 });
    const [{ sourcePath }] = listed.value.items;
    const found = await next.call("search_index", { query: TAIL, limit: 3 }, "again");
    const chunks = await next.call("list_index_chunks", { sourcePath, limit: 2 });
    const chunk = await next.call(
      "read_index_chunk",
      { chunkId: found.value.results[0].chunkId },
      "read-chunk",
    );

    expect(sourcePath).toBe(mcpSourceUrl("docs", sha256Hex(FULL_TEXT)));
    expect(found.value.results[0].snippet).toContain(TAIL);
    expect(chunks.value.items).toHaveLength(2);
    expect(chunks.value.items[0].textPreview).toMatch(framed);
    expect(chunks.value.items[0].source).not.toHaveProperty("mcp");
    expect(chunks.value.items[0].source.url).toBe("");
    expect(chunk.value.chunks[0].text).toMatch(framed);
    const matches = await next.call("find_in_index", { pattern: TAIL, mode: "literal", limit: 2 });
    expect(matches.value.items[0].context).toMatch(framed);
    expect(matches.value.items[0].match).toMatch(framed);
    expect(matches.value.items[0].source).not.toHaveProperty("url");
    expect(chunk.value.chunks[0].source).toEqual({ kind: "web", title: "Docs › read_page" });
    const section = await next.call(
      "read_index_section",
      { chunkId: found.value.results[0].chunkId },
      "read-section",
    );
    const outline = await next.call("get_index_source_outline", { sourcePath });
    const summary = await next.call("summarize_index_source", { sourcePath });
    const shown = [found, chunks, chunk, section, outline, summary, matches].map((answer) =>
      withholdMcpText(JSON.stringify(answer.value)),
    );
    expect(section.value.section.chunks[0].text).toMatch(framed);
    expect(outline.value.outline.sections[0].title).toBe("Section 1");
    expect(shown.join("")).not.toContain("Hidden");
    const snapshot = next.created.evidence.snapshot();
    expect(snapshot.evidence[0]!.source).toMatchObject({ mcp: { serverName: "Docs" } });
    expect(snapshot.provenance[0]!.calls.every((entry) => entry.tool === "mcp")).toBe(true);
  });

  it("searches only the saved MCP results while the web is off, and every stored page while it is on", async () => {
    const chat = setupChatWebPages();
    chat.settings.embedding = null;
    await chat.pages.save(page("web-old", { text: `An old page about the ${TAIL}.` }));
    const resultOf = (messages: string[], index: number) =>
      JSON.parse(messages[index]!) as { resultId?: string; results?: { evidenceId: string }[] };
    const text = `${HEAD} ${TAIL} closes it.`;
    const { mcp } = mcpHarness({ role: "web-search", toolText: text });
    let handle = "";
    const rounds = (request: ModelRoundRequest, index: number): ModelRoundResult => {
      const tools = request.messages.filter((message) => message.role === "tool");
      if (tools.length > 0)
        handle = /"resultId":"(mcpres_[^"]+)"/u.exec(String(tools[0]!.content))?.[1] ?? "";
      const call = [
        { name: TOOL, arguments: { query: "pdf" } },
        { name: "add_to_index", arguments: { resultId: handle } },
        { name: "search_index", arguments: { query: TAIL, limit: 5 } },
      ][index - 1];
      return call
        ? {
            items: [{ type: "toolCall", call: { id: `c${index}`, ...call } }],
            stopReason: "tool_calls",
          }
        : FINAL;
    };

    const thinking = runThinking(mcp, rounds, undefined, { webPages: chat.pages });
    await thinking.events;
    const messages = thinking.toolMessages();
    const [first] = thinking.modelRound.requests;
    const offered = first!.tools?.map((tool) => tool.function.name) ?? [];
    const found = resultOf(messages, 2).results!.map((result) => result.evidenceId);

    expect(offered).toEqual(expect.arrayContaining(["search_index", "add_to_index"]));
    expect(offered).not.toContain("search_web");
    expect(first!.messages[0]!.content).toContain("A long result is saved there on its own");
    expect(found).toHaveLength(1);
    expect(found).not.toContain(webEvidenceId("https://example.org/web-old"));

    const open = turn(chat, "basic");
    const read = await open.call(open.tool, {}, "read");
    await open.call("add_to_index", { resultId: read.value.resultId }, "add");
    const both = await open.call("search_index", { query: TAIL, limit: 5 }, "both");
    expect(both.value.results.map((result: { evidenceId: string }) => result.evidenceId)).toEqual(
      expect.arrayContaining([webEvidenceId("https://example.org/web-old"), read.value.evidenceId]),
    );
    expect(open.created.tools.pageContent()).toBeUndefined();
  });

  it("keeps the text of an MCP result of a run with no index masked in the pages of the run", async () => {
    const chat = setupChatWebPages();
    const kept = FULL_TEXT.length - 100;
    const run = turn(chat, "basic", { web: false, pages: new RunChatWebPages(kept) });
    const empty = await run.call("find_in_pages", { query: TAIL }, "empty");
    const read = await run.call(run.tool, {}, "read");
    const again = await run.call(run.tool, {}, "again");
    expect(empty.error).toMatchObject({
      code: "no-pages-fetched",
      message: "This chat holds no saved result yet. Call add_to_index first.",
    });
    const added = await run.call("add_to_index", { resultId: read.value.resultId }, "add");
    const found = await run.call("find_in_pages", { query: TAIL, mode: "literal" }, "find");
    const [passage] = found.value.matches;
    const range = await run.call(
      "read_page_range",
      { resultId: passage.resultId, offset: passage.offset - 40, length: 200 },
      "range",
    );

    expect(added.value).toMatchObject({
      evidenceId: read.value.evidenceId,
      search: "find_in_pages",
      read: "read_page_range",
    });
    const missing = await run.call("read_page_range", { resultId: "missing" }, "missing");
    expect(missing.error).toMatchObject({
      code: "page-not-in-session",
      message: "This result is not available in this chat. Save it again with add_to_index.",
    });
    expect(read.value.hint).toContain("find_in_pages and read_page_range");
    expect(read.value.totalChars).toBe(kept);
    expect(again.value.totalChars).toBe(kept);
    expect(passage.text).toMatch(framed);
    expect(passage).not.toHaveProperty("url");
    expect(found.value.pages[0]).not.toHaveProperty("url");
    expect(range.value.text).toMatch(framed);
    expect(range.value).not.toHaveProperty("url");
    const shown = [added, found, range].map((answer) => JSON.stringify(answer.value)).join("");
    expect(shown).not.toContain("mcp://");
    expect(withholdMcpText(shown)).not.toContain("quokka");
    expect(withholdMcpText(shown)).not.toContain("Hidden");
    expect(run.created.evidence.snapshot().evidence[0]!.source).toMatchObject({
      mcp: { serverName: "Docs" },
    });
    expect(await chat.pages.list()).toEqual([]);
  });

  it.each([
    ["the chat index", false, "search_index", TAIL],
    ["the memory of the run", true, "find_in_pages", TAIL],
  ])(
    "saves a result with add_to_index and searches it in the same Instant loop over %s",
    async (_name, direct, search, query) => {
      const chat = setupChatWebPages();
      chat.settings.embedding = null;
      const pages = direct ? new RunChatWebPages(4_000_000) : chat.pages;
      const { mcp } = mcpHarness({ role: "web-search", toolText: `${HEAD} ${TAIL} closes it.` });
      let handle = "";
      const rounds = (request: ModelRoundRequest, index: number): ModelRoundResult => {
        const tools = request.messages.filter((message) => message.role === "tool");
        if (tools.length > 0) {
          handle = /"resultId":"(mcpres_[^"]+)"/u.exec(String(tools[0]!.content))?.[1] ?? "";
        }
        const call = [
          { name: TOOL, arguments: { query: "pdf" } },
          { name: "add_to_index", arguments: { resultId: handle } },
          { name: search, arguments: { query, limit: 3 } },
          { name: "run_js", arguments: { code: "1", inputs: {} } },
        ][index - 1];
        return call
          ? {
              items: [{ type: "toolCall", call: { id: `c${index}`, ...call } }],
              stopReason: "tool_calls",
            }
          : FINAL;
      };

      const instant = runInstant(mcp, rounds, { webPages: pages });
      await instant.events;
      const offered = instant.modelRound.requests[0]!.tools?.map((tool) => tool.function.name);
      const messages = instant.toolMessages();

      expect(offered).toEqual(expect.arrayContaining([TOOL, "add_to_index", search]));
      expect(offered).not.toContain("run_js");
      expect(offered).not.toContain("search_web");
      expect(messages[2]).toContain(TAIL);
      expect(messages[2]).toMatch(/<mcp-source-text>/u);
      expect(messages[3]).toContain("tool-not-offered");
      expect(instant.scriptRuns).toEqual([]);
      expect(await pages.list()).toHaveLength(1);
    },
  );

  it("keeps the MCP text of all the toolsets of a run in memory within one budget and refuses the save past it", async () => {
    const pages = new RunChatWebPages(4_000_000);
    const origin = { serverId: "other", serverName: "Other", tool: "read", embed: false };
    const hold = (id: string, length: number) =>
      pages.save(page(id, { mcp: origin, text: "x".repeat(length) }));
    const save = async (text: string) => {
      const created = createResearchToolRegistry({
        availability: {
          searchMode: "indexOnly",
          noteAccess: false,
          activeFileAccess: false,
          retrieverAvailable: false,
          webProviderAvailable: false,
          noteMutationAccess: false,
        },
        webPages: pages,
        mcp: mcpSourceToolset(text),
        mcpEvidence: true,
      });
      const read = await created.tools.execute({
        id: "r",
        name: "mcp_docs_read_page",
        arguments: {},
      });
      const { resultId } = (read as { value: { resultId: string } }).value;
      return created.tools.execute({ id: "a", name: "add_to_index", arguments: { resultId } });
    };

    const half = MCP_HANDLE_TEXT_CHARS / 2;
    await hold("held-1", half);
    await hold("held-2", half - "Fresh text.".length);
    const atLimit = await save("Fresh text.");
    const over = await save("Past text.");
    const refused = await hold("held-3", 1);
    const replaced = await hold("held-2", half - "Fresh text.".length);
    const web = await pages.save(page("web", { text: "w".repeat(MCP_HANDLE_TEXT_CHARS + 1) }));

    expect(atLimit.ok).toBe(true);
    expect(refused).toBeUndefined();
    expect(web?.chars).toBe(MCP_HANDLE_TEXT_CHARS + 1);
    expect(replaced).toBeDefined();
    expect(over).toMatchObject({
      ok: false,
      error: {
        code: "mcp-result-not-stored",
        message: "The chat index could not keep this result.",
      },
    });
  });
});
