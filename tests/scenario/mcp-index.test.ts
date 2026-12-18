import { describe, expect, it, vi } from "vitest";

import { createLogContext } from "@adapters/model-provider/common/http";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import type { ChatWebPages, McpApprovalPort, McpClientPort } from "@application/ports";
import { createMcpTurnToolset } from "@application/use-cases/mcp";
import type { PageToolSet } from "@core/agent";
import { withheldMcpPayload } from "@core/diagnostics";
import { MCP_RESULT_CHARS } from "@core/mcp";
import { mcpSourceUrl, withholdMcpText } from "@core/retrieval";
import { sha256Hex } from "@shared/sha256";
import { setupChatWebPages } from "../support/chatWebPages";
import { mcpProfileWithTools } from "../support/mcpProfiles";

const allowAll: McpApprovalPort = { request: async () => "allow" };
const framed = /^<mcp-source-text>\n[\s\S]*<\/mcp-source-text>$/;
const HEAD = "Opening statement of the manual.";
const TAIL = "quokka migration protocol";
const FULL_TEXT = `# Hidden heading\n\n${HEAD} ${"Plain filler sentence about nothing. ".repeat(3_000)}${TAIL} closes it. ${"More filler words. ".repeat(500)}`;

function turn(chat: ReturnType<typeof setupChatWebPages>, pageToolSet: PageToolSet) {
  const text = FULL_TEXT;
  const client = {
    callTool: async () => ({ content: [{ type: "text", text }] }),
  } as unknown as McpClientPort;
  const profile = {
    ...mcpProfileWithTools("docs", "Docs", ["read_page"]),
    role: "web-search" as const,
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
        searchMode: "webOnly",
        noteAccess: false,
        activeFileAccess: false,
        retrieverAvailable: false,
        webProviderAvailable: true,
        noteMutationAccess: false,
      },
      searchProvider: { search: vi.fn(), fetchPage: vi.fn() },
      webPages: chat.pages as ChatWebPages,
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
    expect(read.value.text).not.toContain(TAIL);
    const added = await call("add_to_index", { resultId: read.value.resultId }, "add");
    const found = await call("search_index", { query: TAIL, limit: 3 }, "find");

    expect(added.value).toMatchObject({
      evidenceId: read.value.evidenceId,
      search: "search_index",
      read: "read_index_chunk",
    });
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
});
