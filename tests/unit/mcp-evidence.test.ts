import { describe, expect, it } from "vitest";

import type { McpApprovalPort, McpClientPort } from "@application/ports";
import { openedEvidenceIds, unreadWebChunks } from "@application/sources";
import { createMcpTurnToolset } from "@application/use-cases/mcp";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import { MCP_EVIDENCE_ITEMS, MCP_RESULT_CHARS, type McpServerRole } from "@core/mcp";
import { mcpSourceUrl } from "@core/retrieval";
import { sha256Hex } from "@shared/sha256";
import { mcpProfileWithTools } from "../support/mcpProfiles";

const allowAll: McpApprovalPort = { request: async () => "allow" };

type Reply = Record<string, unknown>;

function setup(
  reply: (call: number, args: Record<string, unknown>) => Reply,
  options: { role?: McpServerRole; mcpEvidence?: boolean } = {},
) {
  let calls = 0;
  const client = {
    callTool: async (_profile: unknown, _tool: string, args: Record<string, unknown>) =>
      reply(calls++, args),
  } as unknown as McpClientPort;
  const profile = {
    ...mcpProfileWithTools("tracker", "Tracker", ["search"]),
    role: options.role ?? ("web-search" as const),
    toolApproval: "allow-all" as const,
  };
  const mcp = createMcpTurnToolset({
    servers: [{ profile, enabled: true, overridden: false }],
    desktop: true,
    chatSessionId: "chat-1",
    client,
    approval: allowAll,
  });
  const created = createResearchToolRegistry({
    availability: {
      searchMode: "none",
      noteAccess: false,
      activeFileAccess: false,
      retrieverAvailable: false,
      webProviderAvailable: false,
      noteMutationAccess: false,
    },
    mcp,
    ...(options.mcpEvidence === false ? {} : { mcpEvidence: true }),
  });
  const name = mcp.tools[0]!.definition.function.name;
  const call = async (id: string, args: Record<string, unknown> = {}) => {
    const run = await created.tools.execute({ id, name, arguments: args });
    return run.ok ? (run.value as Record<string, unknown>) : undefined;
  };
  return { mcp, created, call };
}

function text(value: string): Reply {
  return { content: [{ type: "text", text: value }] };
}

describe("MCP results as evidence", () => {
  it("makes one source per full text, whatever the model saw of it", async () => {
    const full = "a".repeat(MCP_RESULT_CHARS + 5_000);
    const texts = [full, full, `${"a".repeat(MCP_RESULT_CHARS)}${"b".repeat(5_000)}`];
    const { created, mcp, call } = setup((index) => text(texts[index]!));

    const [first, repeat, other] = [await call("c1"), await call("c2"), await call("c3")];

    expect(first?.evidenceId).toBe(repeat?.evidenceId);
    expect(other?.evidenceId).not.toBe(first?.evidenceId);
    expect(mcp.fullResult("c1")?.text).toBe(full);
    const snapshot = created.evidence.snapshot();
    expect(snapshot.evidence).toHaveLength(2);
    const [chunk] = snapshot.evidence;
    expect(chunk).toMatchObject({
      id: first?.evidenceId,
      text: "a".repeat(MCP_RESULT_CHARS),
      source: {
        kind: "web",
        wasContentFetched: true,
        title: "Tracker › search",
        url: mcpSourceUrl("tracker", sha256Hex(full)),
        mcp: { serverId: "tracker", serverName: "Tracker", tool: "search" },
      },
    });
    expect(snapshot.provenance[0]?.calls).toEqual([
      { callId: "c1", tool: "mcp" },
      { callId: "c2", tool: "mcp" },
    ]);
  });

  it("registers the 40th result of a run and not the 41st, and still knows a repeat", async () => {
    const { created, call } = setup((index) =>
      text(`${"a".repeat(MCP_RESULT_CHARS)}${index > MCP_EVIDENCE_ITEMS ? 0 : index}`),
    );
    const values: (Record<string, unknown> | undefined)[] = [];
    for (let index = 0; index <= MCP_EVIDENCE_ITEMS; index += 1)
      values.push(await call(`c${index}`));

    expect(values[MCP_EVIDENCE_ITEMS - 1]?.evidenceId).toEqual(expect.any(String));
    expect(values[MCP_EVIDENCE_ITEMS]).not.toHaveProperty("evidenceId");
    expect(values[MCP_EVIDENCE_ITEMS]?.text).toBe("a".repeat(MCP_RESULT_CHARS));
    expect((await call("again"))?.evidenceId).toBe(values[0]?.evidenceId);
    expect(created.evidence.snapshot().evidence).toHaveLength(MCP_EVIDENCE_ITEMS);
  });

  it("keeps a claimed address only when it is a public http(s) link", async () => {
    const { created, call } = setup((index) => text(`page ${index}`));

    await call("c1", { url: "http://127.0.0.1/admin" });
    await call("c2", { url: "https://example.com/news?id=1" });

    const origins = created.evidence
      .snapshot()
      .evidence.map((chunk) => (chunk.source.kind === "web" ? chunk.source.mcp : undefined));
    expect(origins[0]).not.toHaveProperty("claimedUrl");
    expect(origins[1]?.claimedUrl).toBe("https://example.com/news?id=1");
  });

  it("serializes structured content after the text and cites a result that has only that", async () => {
    const replies: Reply[] = [
      { ...text("Found"), structuredContent: { rows: 2 } },
      { content: [], structuredContent: { rows: 3 } },
      { content: [] },
      {
        content: [],
        structuredContent: Object.fromEntries(
          Array.from({ length: 200 }, (_, key) => [`k${key}`, "y".repeat(200)]),
        ),
      },
    ];
    const { created, mcp, call } = setup((index) => replies[index]!);

    const [mixed, structured, empty] = [await call("c1"), await call("c2"), await call("c3")];
    await call("c4");

    expect(mcp.fullResult("c1")?.text).toBe('Found\n{"rows":2}');
    expect(structured?.evidenceId).toEqual(expect.any(String));
    const texts = created.evidence.snapshot().evidence.map((chunk) => chunk.text);
    expect(texts.slice(0, 2)).toEqual(['Found\n{"rows":2}', '{"rows":3}']);
    expect(texts[2]).toHaveLength(MCP_RESULT_CHARS);
    expect(texts[2]?.startsWith('{"k0":"yy')).toBe(true);
    expect(mixed?.evidenceId).toEqual(expect.any(String));
    expect(empty).not.toHaveProperty("evidenceId");
  });

  it("gives no evidence id to an actions server or when the run does not ask for evidence", async () => {
    const actions = setup(() => text("done"), { role: "actions" });
    const off = setup(() => text("done"), { mcpEvidence: false });

    expect(await actions.call("c1")).not.toHaveProperty("evidenceId");
    expect(await off.call("c1")).not.toHaveProperty("evidenceId");
    expect(actions.created.evidence.snapshot().evidence).toHaveLength(0);
    expect(off.created.evidence.snapshot().evidence).toHaveLength(0);
  });

  it("counts a registered result as read, so it is not offered for opening", async () => {
    const { created, call } = setup(() => text("body"));
    const value = await call("c1");

    const snapshot = created.evidence.snapshot();

    expect(openedEvidenceIds(snapshot)).toEqual(new Set([value?.evidenceId]));
    expect(unreadWebChunks(snapshot)).toEqual([]);
  });
});
