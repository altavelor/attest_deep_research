import { describe, expect, it } from "vitest";

import type { McpApprovalPort, McpClientPort } from "@application/ports";
import {
  McpResultHandles,
  McpSource,
  mcpEvidenceId,
  openedEvidenceIds,
  unreadWebChunks,
} from "@application/sources";
import { createMcpTurnToolset } from "@application/use-cases/mcp";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import {
  MCP_CLAIMED_URL_CHARS,
  MCP_EVIDENCE_ITEMS,
  MCP_RESULT_CHARS,
  type McpServerRole,
} from "@core/mcp";
import { mcpSourceUrl } from "@core/retrieval";
import { sha256Hex } from "@shared/sha256";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { mcpProfileWithTools } from "../support/mcpProfiles";

const allowAll: McpApprovalPort = { request: async () => "allow" };

type Reply = Record<string, unknown>;

function setup(
  reply: (call: number, args: Record<string, unknown>) => Reply,
  options: {
    role?: McpServerRole;
    mcpEvidence?: boolean;
    server?: string;
    tool?: string;
    webPages?: ReturnType<typeof fakeChatWebPages>;
  } = {},
) {
  let calls = 0;
  const client = {
    callTool: async (_profile: unknown, _tool: string, args: Record<string, unknown>) =>
      reply(calls++, args),
  } as unknown as McpClientPort;
  const profile = {
    ...mcpProfileWithTools("tracker", options.server ?? "Tracker", [options.tool ?? "search"]),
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
    ...(options.webPages ? { webPages: options.webPages } : {}),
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
  it.each(["browser_find", "browser_navigate"])(
    "passes %s output to the model without registering a source",
    async (tool) => {
      const webPages = fakeChatWebPages();
      const longSnapshot = "Browser snapshot ".repeat(MCP_RESULT_CHARS);
      const { created, call } = setup(() => text(longSnapshot), { tool, webPages });
      const result = await call("browser", { url: "https://example.com" });
      expect(result?.text).toContain("Browser snapshot");
      expect(result).not.toHaveProperty("indexed");
      expect(await webPages.list()).toEqual([]);
      expect(result).not.toHaveProperty("evidenceId");
      expect(result).not.toHaveProperty("resultId");
      expect(created.evidence.snapshot().evidence).toEqual([]);
    },
  );

  it("makes one source per full text, whatever the model saw of it", async () => {
    const full = "a".repeat(MCP_RESULT_CHARS + 5_000);
    const texts = [full, full, `${"a".repeat(MCP_RESULT_CHARS)}${"b".repeat(5_000)}`];
    const { created, mcp, call } = setup((index) => text(texts[index]!));

    const [first, repeat, other] = [await call("c1"), await call("c2"), await call("c3")];

    expect(first?.evidenceId).toBe(repeat?.evidenceId);
    expect(other?.evidenceId).not.toBe(first?.evidenceId);
    expect(first?.evidenceId).toBe(mcpEvidenceId("tracker", full));
    expect(mcp.fullResult("c1")).toBeUndefined();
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

  it("titles a source with the server and tool name revealed and cut to 64 characters each", async () => {
    const { created, call } = setup(() => text("page"), {
      server: `S\u202E${"s".repeat(100)}`,
      tool: `t${"t".repeat(100)}\u202E`,
    });

    await call("c1");

    expect(created.evidence.snapshot().evidence[0]!.source.title).toBe(
      `S\\u202E${"s".repeat(57)} › ${"t".repeat(64)}`,
    );
  });

  it("registers the 40th result of a run and not the 41st, and tells a repeat from a new result by its full text", async () => {
    const long = "a".repeat(MCP_RESULT_CHARS);
    const again = MCP_EVIDENCE_ITEMS + 2;
    const { created, call } = setup((index) => {
      if (index === 0 || index === again) return text(`${long}X`);
      return text(index === again - 1 ? `${long}Y` : `result ${index}`);
    });
    const values: (Record<string, unknown> | undefined)[] = [];
    for (let index = 0; index <= again; index += 1) values.push(await call(`c${index}`));

    expect(values[MCP_EVIDENCE_ITEMS - 1]?.evidenceId).toEqual(expect.any(String));
    expect(values[MCP_EVIDENCE_ITEMS]).not.toHaveProperty("evidenceId");
    expect(values[MCP_EVIDENCE_ITEMS]?.text).toBe(`result ${MCP_EVIDENCE_ITEMS}`);
    expect(values[again - 1]).not.toHaveProperty("evidenceId");
    expect(values[again]?.evidenceId).toBe(values[0]?.evidenceId);
    expect(created.evidence.snapshot().evidence).toHaveLength(MCP_EVIDENCE_ITEMS);
  });

  it("keeps a claimed address only when it is a public http(s) link of at most 2048 characters", async () => {
    const link = (length: number) => `https://example.com/${"p".repeat(length - 20)}`;
    const { created, call } = setup((index) => text(`page ${index}`));

    await call("c1", { url: "http://127.0.0.1/admin" });
    await call("c2", { url: "https://example.com/news?id=1" });
    await call("c3", { url: link(MCP_CLAIMED_URL_CHARS) });
    await call("c4", { url: link(MCP_CLAIMED_URL_CHARS + 1) });

    const origins = created.evidence
      .snapshot()
      .evidence.map((chunk) => (chunk.source.kind === "web" ? chunk.source.mcp : undefined));
    expect(origins[0]).not.toHaveProperty("claimedUrl");
    expect(origins[1]?.claimedUrl).toBe("https://example.com/news?id=1");
    expect(origins[2]?.claimedUrl).toBe(link(MCP_CLAIMED_URL_CHARS));
    expect(origins[3]).not.toHaveProperty("claimedUrl");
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
    const { created, call } = setup((index) => replies[index]!);

    const [mixed, structured, empty] = [await call("c1"), await call("c2"), await call("c3")];
    await call("c4");

    expect(mixed?.evidenceId).toBe(mcpEvidenceId("tracker", 'Found\n{"rows":2}'));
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

  it("never serves a stale or unneeded full result", async () => {
    const replies: Reply[] = [text("first"), { content: [] }];
    const evidence = setup((index) => replies[index]!);
    const fresh = await evidence.call("c1");
    const reused = await evidence.call("c1");

    expect(fresh?.evidenceId).toEqual(expect.any(String));
    expect(reused).not.toHaveProperty("evidenceId");
    expect(evidence.created.evidence.snapshot().evidence).toHaveLength(1);

    const context = (callId: string) => ({
      callId,
      signal: new AbortController().signal,
      emit: () => undefined,
    });
    const search = setup(() => text("body"), { mcpEvidence: false });
    for (let index = 0; index < 9; index += 1)
      await search.mcp.tools[0]!.execute({}, context(`k${index}`));
    expect(search.mcp.fullResult("k0")).toBeUndefined();
    expect(search.mcp.fullResult("k1")?.text).toBe("body");
    expect(search.mcp.fullResult("k8")?.text).toBe("body");
    expect(search.mcp.fullResult("k8")).toBeUndefined();

    const stale = setup((index) => (index === 0 ? text("body") : { content: [] }), {
      mcpEvidence: false,
    });
    await stale.mcp.tools[0]!.execute({}, context("s"));
    await stale.mcp.tools[0]!.execute({}, context("s"));
    expect(stale.mcp.fullResult("s")).toBeUndefined();

    const actions = setup(() => text("body"), { role: "actions" });
    await actions.mcp.tools[0]!.execute({}, context("a1"));
    expect(actions.mcp.fullResult("a1")).toBeUndefined();
  });
  const longResult = (save: () => Promise<{ chars: number } | undefined>, signal: AbortSignal) => {
    const { mcp, created } = setup(() => text("x".repeat(MCP_RESULT_CHARS + 1)));
    const source = new McpSource(mcp, created.evidence, new McpResultHandles(), {
      direct: false,
      save,
    });
    return source.tools()[0]!.execute({}, { callId: "c", signal, emit: () => undefined });
  };

  it("keeps the long result and the call when the write throws", async () => {
    const failed = await longResult(
      async () => Promise.reject(new Error("disk full")),
      new AbortController().signal,
    );

    expect(failed).toMatchObject({ ok: true, value: { truncated: true } });
  });

  it("ends the call with the abort reason when the turn is cancelled during the write", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    const cancelled = longResult(async () => {
      controller.abort(reason);
      return { chars: 1 };
    }, controller.signal);

    await expect(cancelled).rejects.toBe(reason);
  });
});
