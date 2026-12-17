import { describe, expect, it } from "vitest";

import { MCP_ERROR_MESSAGES, McpError } from "@core/mcp";
import { McpConnectionPool } from "@adapters/mcp";
import { createFakeMcpServer, type FakeMcpScript } from "../support/mcpFakeServer";
import { mcpProfileWithTools } from "../support/mcpProfiles";
import { settle } from "../support/async";

const profile = mcpProfileWithTools("tracker", "Tracker", ["search"]);
const never = new AbortController().signal;

function setup(script: FakeMcpScript = {}) {
  const server = createFakeMcpServer({
    sessionId: "s-1",
    ...script,
    results: {
      "tools/call": () => ({ content: [{ type: "text", text: "ok" }] }),
      ...script.results,
    },
  });
  const pool = new McpConnectionPool({
    fetch: server.fetch,
    desktop: true,
    clientInfo: { name: "attest", version: "test" },
  });
  const methods = () =>
    server.requests.map((request) => request.body?.method ?? request.httpMethod);
  return { server, pool, methods };
}

describe("MCP tool sessions", () => {
  it("lets concurrent first calls share one initialize", async () => {
    const { pool, methods } = setup();
    await Promise.all([
      pool.callTool(profile, "search", {}, never),
      pool.callTool(profile, "search", {}, never),
    ]);
    expect(methods().filter((method) => method === "initialize")).toHaveLength(1);
    expect(methods().filter((method) => method === "tools/call")).toHaveLength(2);
  });

  it("reopens an expired session once and repeats the call", async () => {
    let expired = 1;
    const { pool, methods } = setup({
      respond: (request) =>
        request.body?.method === "tools/call" && expired-- > 0
          ? new Response(null, { status: 404 })
          : undefined,
    });
    await expect(pool.callTool(profile, "search", {}, never)).resolves.toMatchObject({
      content: [{ text: "ok" }],
    });
    expect(methods().filter((method) => method === "initialize")).toHaveLength(2);
  });

  it("lets concurrent calls on an expired session share one fresh session", async () => {
    let initializes = 0;
    const gate: { open?: () => void; deleted?: () => void } = {};
    const opened = new Promise<void>((resolve) => (gate.open = resolve));
    const deleted = new Promise<void>((resolve) => (gate.deleted = resolve));
    const { pool, server, methods } = setup({
      respond: async (request): Promise<Response> => {
        if (request.httpMethod === "DELETE") gate.deleted?.();
        if (request.body?.method === "initialize") initializes += 1;
        if (request.body?.method !== "tools/call" || initializes > 1) {
          return undefined as unknown as Response;
        }
        if (server.requests.filter((r) => r.body?.method === "tools/call").length === 2) {
          gate.open?.();
        }
        await opened;
        if ((request.body?.params?.arguments as { n?: number } | undefined)?.n === 2) {
          await deleted;
          await settle();
        }
        return new Response(null, { status: 404 });
      },
    });
    const results = await Promise.all([
      pool.callTool(profile, "search", { n: 1 }, never),
      pool.callTool(profile, "search", { n: 2 }, never),
    ]);
    expect(results).toHaveLength(2);
    expect(methods().filter((method) => method === "initialize")).toHaveLength(2);
    const sent = server.requests
      .filter((request) => request.body?.method === "tools/call")
      .map((request) => request.body?.params?.arguments);
    expect(sent).toEqual([{ n: 1 }, { n: 2 }, { n: 1 }, { n: 2 }]);
  });

  it("replaces the session when the transport changes and closes it on release", async () => {
    const { pool, methods } = setup();
    await pool.callTool(profile, "search", {}, never);
    const moved = {
      ...profile,
      transport: { ...profile.transport, url: "https://other.example/mcp" },
    } as typeof profile;
    await pool.callTool(moved, "search", {}, never);
    expect(methods().filter((method) => method === "initialize")).toHaveLength(2);
    await pool.release(profile.id);
    expect(methods().filter((method) => method === "DELETE")).toHaveLength(2);
  });

  it("rejects a call after the client is disposed", async () => {
    const { pool, methods } = setup();
    await pool.callTool(profile, "search", {}, never);
    await pool.dispose();
    expect(methods()).toContain("DELETE");
    const failure = await pool.callTool(profile, "search", {}, never).catch((error) => error);
    expect(failure).toBeInstanceOf(McpError);
    expect((failure as McpError).message).toContain(MCP_ERROR_MESSAGES["mcp-unreachable"]);
  });

  it("logs the method, duration and outcome of each call without bodies or the URL path", async () => {
    const server = createFakeMcpServer({
      sessionId: "s-1",
      results: { "tools/call": () => ({ content: [{ type: "text", text: "RESULTTOKEN" }] }) },
    });
    const entries: unknown[] = [];
    let clock = 0;
    const pool = new McpConnectionPool({
      fetch: server.fetch,
      desktop: true,
      clientInfo: { name: "attest", version: "test" },
      now: () => new Date((clock += 5)),
      log: { logResponse: (entry) => entries.push(entry) },
    });
    await pool.callTool(profile, "search", { query: "ARGTOKEN" }, never);
    await expect(pool.readResource(profile, "docs://x", never)).rejects.toBeInstanceOf(McpError);

    expect(entries).toEqual([
      expect.objectContaining({
        url: "https://tracker.example",
        method: "mcp tools/call",
        status: 200,
        statusText: "ok",
        durationMs: 5,
      }),
      expect.objectContaining({ method: "mcp resources/read", status: 0 }),
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/ARGTOKEN|RESULTTOKEN|docs:|\/mcp/u);
  });
});
