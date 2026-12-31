import type { ToolContext } from "@core/agent";
import { withheldMcpPayload, type ToolCallDiagnostic } from "@core/diagnostics";
import { frameMcpText } from "@core/retrieval";
import {
  MCP_DIAGNOSTIC_CALLS_LIMIT,
  McpCallLog,
  readMcpServerProfiles,
  type ChatMcpServer,
  type McpCallDiagnostics,
  type McpServerProfile,
} from "@core/mcp";
import type { McpApprovalPort, McpClientPort } from "@application/ports";
import { createMcpTurnToolset } from "@application/use-cases/mcp";
import { mcpProfileWithTools } from "../support/mcpProfiles";

const SECRET = "sk-live-0123456789";

function client(overrides: Partial<McpClientPort> = {}): McpClientPort {
  return {
    inspect: () => Promise.reject(new Error("not used")),
    callTool: async () => ({ content: [{ type: "text", text: "done" }] }),
    getPrompt: async () => ({ messages: [] }),
    readResource: async () => ({ contents: [] }),
    release: async () => undefined,
    ...overrides,
  } as McpClientPort;
}

const declineAll: McpApprovalPort = { request: async () => "decline" };

function context(callId: string, signal = new AbortController().signal): ToolContext {
  return { callId, signal } as ToolContext;
}

function toolset(
  profile: McpServerProfile,
  options: { client?: McpClientPort; now?: () => number } = {},
) {
  const servers: ChatMcpServer[] = [{ profile, enabled: true, overridden: false }];
  return createMcpTurnToolset({
    servers,
    desktop: true,
    chatSessionId: "chat-1",
    client: options.client ?? client(),
    approval: declineAll,
    ...(options.now ? { now: options.now } : {}),
  });
}

describe("MCP diagnostics", () => {
  it("keeps every credential of the profile out of the diagnostics", async () => {
    const base = mcpProfileWithTools("tracker", `Tracker ${SECRET}`, [`search_${SECRET}`]);
    const profile: McpServerProfile = {
      ...base,
      toolApproval: "allow-all",
      transport: {
        kind: "streamable-http",
        url: `https://user:pa55word@tracker.example:8443/mcp/PATHTOKEN?key=QUERYTOKEN#FRAGTOKEN`,
        headers: [{ name: "Authorization", value: `Bearer ${SECRET}`, secret: true }],
      },
    };
    const failing = client({
      callTool: () => Promise.reject(new Error(`denied for ${SECRET}`)),
    });
    const set = toolset(profile, { client: failing });
    await set.tools[0]!.execute({ query: "ARGTOKEN" }, context("c1"));

    const diagnostics = set.diagnostics();
    const serialized = JSON.stringify(diagnostics);
    expect(diagnostics.servers[0]!.endpoint).toBe("https://tracker.example:8443");
    for (const leaked of [
      SECRET,
      "pa55word",
      "PATHTOKEN",
      "QUERYTOKEN",
      "FRAGTOKEN",
      "ARGTOKEN",
      "Authorization",
    ]) {
      expect(serialized).not.toContain(leaked);
    }
    expect(diagnostics.calls).toEqual([
      expect.objectContaining({ server: "Tracker [redacted]", item: "search_[redacted]" }),
    ]);
  });

  it("names a local process by its executable alone", () => {
    const local = (command: string) =>
      readMcpServerProfiles([
        {
          id: "local",
          name: "Local",
          enabledByDefault: true,
          transport: {
            kind: "stdio",
            command,
            args: ["-y", "server", "--token", "abc"],
            env: [{ name: "GITHUB_PAT", value: SECRET, secret: true }],
            cwd: "/home/me/secret-project",
          },
        },
      ])[0]!;
    const diagnostics = toolset(local("/opt/tools/bin/npx")).diagnostics();
    expect(diagnostics.servers[0]).toMatchObject({ endpoint: "npx", transport: "stdio" });
    expect(JSON.stringify(diagnostics)).not.toMatch(/abc|secret-project|opt|GITHUB_PAT/u);
    const endpoint = (command: string) =>
      toolset(local(command)).diagnostics().servers[0]!.endpoint;
    expect(endpoint("uvx srv --api-key sk-live/AbC123")).toBe("uvx");
    expect(endpoint('"C:\\Program Files\\node\\node.exe" --key a/b')).toBe("node.exe");
  });

  it("logs each call's outcome, approval and duration by the injected clock without its arguments", async () => {
    let clock = 1_000;
    const profile: McpServerProfile = {
      ...mcpProfileWithTools("tracker", "Tracker", [
        { name: "search", readOnlyHint: true },
        { name: "close", readOnlyHint: false },
      ]),
      toolApproval: "allow-read-only",
    };
    const slow = client({
      callTool: async () => {
        clock += 40;
        return { content: [] };
      },
    });
    const set = toolset(profile, { client: slow, now: () => clock });
    await set.tools[0]!.execute({ query: "ARGTOKEN" }, context("c1"));
    await set.tools[1]!.execute({ id: "ARGTOKEN" }, context("c2"));

    expect(set.diagnostics().calls).toEqual([
      {
        server: "Tracker",
        item: "search",
        itemKind: "tool",
        durationMs: 40,
        ok: true,
        approval: "none",
      },
      {
        server: "Tracker",
        item: "close",
        itemKind: "tool",
        durationMs: 0,
        ok: false,
        errorCode: "mcp-call-declined",
        approval: "asked",
      },
    ]);
  });

  it("records a resource by its catalog title and a refused item under its service tool", async () => {
    const profile: McpServerProfile = {
      ...mcpProfileWithTools("docs", "Docs", [], {
        resources: [{ uri: "docs://labels?token=QUERYTOKEN", name: "labels.md", title: "Labels" }],
      }),
      toolApproval: "allow-all",
    };
    const set = toolset(profile);
    const [read] = set.tools;
    await read!.execute({ uri: "docs://labels?token=QUERYTOKEN" }, context("c1"));
    await read!.execute({ uri: "docs://other" }, context("c2"));

    const calls = set.diagnostics().calls;
    expect(calls.map((call) => [call.item, call.itemKind, call.errorCode])).toEqual([
      ["Labels", "resource", undefined],
      ["read_resource", "resource", "mcp-item-not-permitted"],
    ]);
    expect(JSON.stringify(calls)).not.toContain("QUERYTOKEN");
  });

  it("does not log a call aborted while its approval was pending as declined", async () => {
    const stop = new AbortController();
    const set = createMcpTurnToolset({
      servers: [
        {
          profile: {
            ...mcpProfileWithTools("tracker", "Tracker", ["search"]),
            toolApproval: "ask",
          },
          enabled: true,
          overridden: false,
        },
      ],
      desktop: true,
      chatSessionId: "chat-1",
      client: client(),
      approval: {
        request: async () => {
          stop.abort(new DOMException("Aborted", "AbortError"));
          return "decline";
        },
      },
    });
    await expect(set.tools[0]!.execute({}, context("c1", stop.signal))).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(set.diagnostics().calls).toEqual([]);
  });

  it("keeps calls up to the limit, counts the rest in a last entry and hands out copies", () => {
    const log = new McpCallLog();
    const entry = (item: string): McpCallDiagnostics => ({
      server: "s",
      item,
      itemKind: "tool",
      durationMs: 1,
      ok: true,
      approval: "none",
    });
    for (let index = 0; index < MCP_DIAGNOSTIC_CALLS_LIMIT; index += 1) log.record(entry("a"));
    expect(log.snapshot().map((call) => call.item)).toEqual(
      Array.from({ length: MCP_DIAGNOSTIC_CALLS_LIMIT }, () => "a"),
    );
    log.record(entry("b"));
    log.record(entry("c"));
    const calls = log.snapshot();
    expect(calls).toHaveLength(MCP_DIAGNOSTIC_CALLS_LIMIT + 1);
    expect(calls.at(-1)).toMatchObject({ server: "", item: "… 2 more" });
    calls[0]!.item = "changed";
    expect(log.snapshot()[0]!.item).toBe("a");
  });
});

describe("withheld tool call payloads", () => {
  it("drops the arguments and result preview of an MCP call and of add_to_index but not of another tool", () => {
    const call = (name: string): ToolCallDiagnostic => ({
      id: name,
      name,
      status: "success",
      arguments: { url: "https://example.com/claimed" },
      resultPreview: "text",
      resultBytes: 4,
      round: 1,
    });

    for (const name of ["mcp_docs_read", "add_to_index"]) {
      expect(withheldMcpPayload(call(name))).toEqual({
        id: name,
        name,
        status: "success",
        arguments: { withheld: "mcp" },
        resultBytes: 4,
        round: 1,
      });
    }
    const framed = {
      ...call("search_index"),
      resultPreview: `{"snippet":"${frameMcpText("PRIVATE text")}","score":1`,
    };
    expect(withheldMcpPayload(call("search_index"))).toEqual(call("search_index"));
    expect(withheldMcpPayload(framed).resultPreview).toBe(
      '{"snippet":"[MCP source text withheld]","score":1',
    );
  });
});
