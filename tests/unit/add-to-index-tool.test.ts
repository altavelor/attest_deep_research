import { describe, expect, it, vi } from "vitest";

import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { AddToIndexTool } from "@adapters/research-tools/web/AddToIndexTool";
import { indexMcpResult } from "@adapters/research-tools/web/indexMcpResult";
import type { McpClientPort } from "@application/ports";
import { createMcpTurnToolset } from "@application/use-cases/mcp";
import { McpResultHandles, webEvidenceId } from "@application/sources";
import { executeTool } from "@core/agent";
import {
  MCP_CLAIMED_URL_CHARS,
  MCP_HANDLE_TEXT_CHARS,
  MCP_INDEX_SAVES_PER_RUN,
  MCP_RESULT_HANDLES,
  MCP_SERVER_ID_CHARS,
  MCP_STORED_TEXT_CHARS,
  type McpServerRole,
} from "@core/mcp";
import { mcpSourceUrl } from "@core/retrieval";
import { sha256Hex } from "@shared/sha256";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { mcpProfileWithTools } from "../support/mcpProfiles";

const origin = { serverId: "docs", serverName: "Docs", tool: "read" };
const TEXT = "A long manual. See https://docs.example.com/manual for the rest.";

function setup(args: Record<string, unknown> = {}, embed = true) {
  const webPages = fakeChatWebPages();
  const handles = new McpResultHandles();
  const resultId = handles.add({ origin, embed, title: "Docs › read", text: TEXT, args });
  const tool = new AddToIndexTool({ webPages, evidence: new ResearchEvidenceRegistry(), handles });
  const add = (input: Record<string, unknown>, signal?: AbortSignal) =>
    executeTool(
      tool,
      { id: "c", name: "add_to_index", arguments: { resultId, ...input } },
      signal ? { signal } : {},
    ) as Promise<{
      ok: boolean;
      value?: Record<string, unknown>;
      error?: { code: string; message: string };
    }>;
  return { webPages, handles, resultId, add };
}

type Run = ReturnType<typeof setup>;

describe("add_to_index", () => {
  it.each([
    [
      "unknown-mcp-result",
      "This result handle is not available in this run. Use a resultId returned by an MCP tool call in this run.",
      (run: Run) => run.add({ resultId: "mcpres_missing" }),
    ],
    [
      "mcp-result-not-stored",
      "The chat index could not keep this result.",
      (run: Run) => {
        vi.spyOn(run.webPages, "save").mockResolvedValue(undefined);
        return run.add({});
      },
    ],
    [
      "web-fetch-cancelled",
      "Page fetch was cancelled.",
      (run: Run) => {
        vi.spyOn(run.webPages, "save").mockResolvedValue(undefined);
        return run.add({}, AbortSignal.abort());
      },
    ],
  ])("refuses with %s and its message", async (code, message, arrange) => {
    expect(await arrange(setup())).toMatchObject({ ok: false, error: { code, message } });
  });

  it("takes a claimed address only when it is a public link the call or the text shows", async () => {
    const claimed = async (input: Record<string, unknown>, args: Record<string, unknown> = {}) => {
      const run = setup(args);
      const answer = await run.add(input);
      const [page] = await run.webPages.list();
      return { answer, claimedUrl: page?.mcp?.claimedUrl };
    };
    const shown = "https://docs.example.com/manual";
    const link = (length: number) => `https://docs.example.com/${"p".repeat(length - 25)}`;

    expect((await claimed({ url: shown })).claimedUrl).toBe(shown);
    expect(
      await claimed(
        { url: "https://docs.example.com/other" },
        { url: "https://docs.example.com/other" },
      ),
    ).toMatchObject({
      claimedUrl: "https://docs.example.com/other",
    });
    for (const url of ["https://elsewhere.example.com/page", "http://127.0.0.1/manual"]) {
      expect(await claimed({ url })).toMatchObject({
        answer: { ok: true, value: { urlAccepted: false } },
        claimedUrl: undefined,
      });
    }
    const atLimit = link(MCP_CLAIMED_URL_CHARS);
    expect((await claimed({ url: atLimit }, { url: atLimit })).claimedUrl).toBe(atLimit);
    const over = link(MCP_CLAIMED_URL_CHARS + 1);
    expect((await claimed({ url: over }, { url: over })).claimedUrl).toBeUndefined();
    expect((await claimed({})).answer.value).not.toHaveProperty("urlAccepted");
    expect((await claimed({ url: shown })).answer.value).toMatchObject({ urlAccepted: true });
  });

  it("stores the text under its internal address, never under the address it claims", async () => {
    const { webPages, resultId, add } = setup();
    const url = mcpSourceUrl("docs", sha256Hex(TEXT));

    const answer = await add({ url: "https://docs.example.com/manual", title: "Manual" });

    expect(resultId).toMatch(/^mcpres_/);
    expect(answer.value).toEqual({
      evidenceId: webEvidenceId(url),
      chars: TEXT.length,
      search: "search_index",
      read: "read_index_chunk",
      urlAccepted: true,
    });
    expect(await webPages.list()).toEqual([
      expect.objectContaining({
        evidenceId: webEvidenceId(url),
        url,
        finalUrl: url,
        title: "Manual",
        version: sha256Hex(TEXT),
        contentType: "text/plain",
        status: "read",
        mcp: { ...origin, claimedUrl: "https://docs.example.com/manual", embed: true },
      }),
    ]);
    const declined = setup({}, false);
    await declined.add({});
    expect((await declined.webPages.list())[0]!.mcp!.embed).toBe(false);
    const long = fakeChatWebPages();
    const names = {
      serverId: "s".repeat(MCP_SERVER_ID_CHARS + 1),
      serverName: "n".repeat(MCP_STORED_TEXT_CHARS + 1),
      tool: "t".repeat(MCP_STORED_TEXT_CHARS + 1),
    };
    await indexMcpResult(
      { webPages: long, evidence: new ResearchEvidenceRegistry() },
      { origin: names, embed: false, text: TEXT, title: "T" },
      new AbortController().signal,
    );
    expect((await long.list())[0]!.mcp).toMatchObject({
      serverId: names.serverId.slice(0, MCP_SERVER_ID_CHARS),
      serverName: names.serverName.slice(0, MCP_STORED_TEXT_CHARS),
      tool: names.tool.slice(0, MCP_STORED_TEXT_CHARS),
    });
  });

  it("starts embedding only when the server's consent says so, and reports whether the text was embedded", async () => {
    const run = (embed: boolean) => {
      const webPages = fakeChatWebPages();
      const embedding = vi.spyOn(webPages, "embed");
      if (embed) vi.spyOn(webPages, "get").mockResolvedValue({ state: "indexed" } as never);
      const deps = { webPages, evidence: new ResearchEvidenceRegistry() };
      const input = { origin, embed, text: TEXT, title: "Docs › read" };
      return { embedding, stored: indexMcpResult(deps, input, new AbortController().signal) };
    };

    const allowed = run(true);
    const refused = run(false);

    expect(await allowed.stored).toMatchObject({ chars: TEXT.length, embedded: true });
    expect(allowed.embedding).toHaveBeenCalledOnce();
    expect(await refused.stored).toMatchObject({ embedded: false });
    expect(refused.embedding).not.toHaveBeenCalled();
  });

  it("saves at most 20 distinct results a run, lets a repeat through and refuses the next with its code and text", async () => {
    const webPages = fakeChatWebPages();
    const handles = new McpResultHandles();
    const tool = new AddToIndexTool({
      webPages,
      evidence: new ResearchEvidenceRegistry(),
      handles,
    });
    const add = (text: string) =>
      executeTool(tool, {
        id: "c",
        name: "add_to_index",
        arguments: { resultId: handles.add({ origin, embed: false, title: "t", text, args: {} }) },
      });

    const saved = [];
    for (let index = 0; index < MCP_INDEX_SAVES_PER_RUN; index += 1)
      saved.push(await add(`text ${index}`));

    expect(saved.every((answer) => answer.ok)).toBe(true);
    expect(await add("text 0")).toMatchObject({ ok: true });
    expect(await add("one more")).toMatchObject({
      ok: false,
      error: {
        code: "mcp-index-limit",
        message:
          "This run has already saved the most MCP results to the chat index it may. Search what is saved with search_index.",
      },
    });
    expect(await webPages.list()).toHaveLength(MCP_INDEX_SAVES_PER_RUN);
  });

  it("reveals hidden characters in a title the model gives and keeps its first 100 characters", async () => {
    const { webPages, add } = setup();

    await add({ title: `Manual\u202Ecod${"x".repeat(200)}` });

    expect((await webPages.list())[0]!.title).toBe(`Manual\\u202Ecod${"x".repeat(85)}`);
  });

  it("holds at most 50 results and two million characters of their text, dropping the oldest first", () => {
    const handles = new McpResultHandles();
    const add = (text: string) => handles.add({ origin, embed: true, title: "t", text, args: {} });

    const small = Array.from({ length: MCP_RESULT_HANDLES + 1 }, (_, index) =>
      add(`text ${index}`),
    );
    expect(handles.get(small[0]!)).toBeUndefined();
    expect(handles.get(small[1]!)).toBeDefined();
    expect(handles.get(small.at(-1)!)).toBeDefined();

    const big = "x".repeat(MCP_HANDLE_TEXT_CHARS / 2);
    const [first, second] = [add(big), add(big)];
    expect([first, second].map((id) => handles.get(id) !== undefined)).toEqual([true, true]);
    add("x");
    expect([first, second].map((id) => handles.get(id) !== undefined)).toEqual([false, true]);
  });
  it.each([
    ["a source server in a run that keeps pages in the index", {}, true],
    ["a database server", { role: "database" as const }, true],
    ["an actions server", { role: "actions" as const }, false],
    ["a run that keeps its pages to itself", { direct: true }, false],
    ["a run with no evidence for MCP results", { evidence: false }, false],
    ["a run without a web index", { pages: false }, false],
    ["a run limited to some hosts", { hosts: true }, false],
  ])("offers add_to_index and a resultId for %s: %s", async (_name, change, offered) => {
    const options = { role: "web-search" as McpServerRole, ...change };
    const profile = {
      ...mcpProfileWithTools("docs", "Docs", ["read"]),
      role: options.role,
      embedResults: options.role === "web-search",
      toolApproval: "allow-all" as const,
    };
    const client = {
      callTool: async () => ({ content: [{ type: "text", text: TEXT }] }),
    } as unknown as McpClientPort;
    const mcp = createMcpTurnToolset({
      servers: [{ profile, enabled: true, overridden: false }],
      desktop: true,
      chatSessionId: "chat-1",
      client,
      approval: { request: async () => "allow" },
    });
    const webPages =
      "direct" in change ? ({ ...fakeChatWebPages(), direct: true } as never) : fakeChatWebPages();
    const created = createResearchToolRegistry({
      availability: {
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
        noteMutationAccess: false,
      },
      searchProvider: { search: vi.fn(), fetchPage: vi.fn() },
      ...("pages" in change ? {} : { webPages }),
      ...("hosts" in change ? { pageHosts: ["example.com"] } : {}),
      mcp,
      ...("evidence" in change ? {} : { mcpEvidence: true }),
    });
    const name = mcp.tools[0]!.definition.function.name;

    const read = await created.tools.execute({ id: "c", name, arguments: {} });

    expect(created.tools.definitions(["add_to_index"])).toHaveLength(offered ? 1 : 0);
    expect(read.ok && "resultId" in (read.value as object)).toBe(offered);
    if (!offered) return;
    const { resultId } = (read as { value: { resultId: string } }).value;
    await created.tools.execute({ id: "a", name: "add_to_index", arguments: { resultId } });
    expect((await webPages.list())[0]!.mcp!.embed).toBe(options.role === "web-search");
  });
});
