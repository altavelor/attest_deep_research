import { describe, expect, it, vi } from "vitest";

import {
  MCP_CATALOG_PAGE_LIMIT,
  MCP_CONNECT_TIMEOUT_MS,
  MCP_ERROR_MESSAGES,
  MCP_STORED_TEXT_CHARS,
  readMcpServerProfiles,
  type McpServerProfile,
} from "@core/mcp";
import { McpConnectionPool } from "@adapters/mcp";
import { McpCatalogService } from "@application/use-cases/mcp";
import { createFakeMcpServer, type FakeMcpScript } from "../support/mcpFakeServer";
import { runPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

const SECRET = "sk-live-0123456789";

function httpProfile(extraHeaders: Array<Record<string, unknown>> = []): McpServerProfile {
  return readMcpServerProfiles([
    {
      id: "tracker",
      name: "Tracker",
      transport: {
        kind: "streamable-http",
        url: "https://tracker.example/mcp",
        headers: [
          { name: "Authorization", value: `Bearer ${SECRET}`, secret: true },
          ...extraHeaders,
        ],
      },
    },
  ])[0];
}

function poolFor(fetch: typeof globalThis.fetch, desktop = true): McpConnectionPool {
  return new McpConnectionPool({ fetch, desktop, clientInfo: { name: "attest", version: "test" } });
}

type Outcome = Record<string, unknown> & { code?: string; message?: string };

function outcome(pending: Promise<unknown>): Promise<Outcome> {
  return pending.then(
    (value) => value as Outcome,
    (error: unknown) => error as Outcome,
  );
}

async function inspectWith(script: FakeMcpScript, profile = httpProfile()) {
  const server = createFakeMcpServer(script);
  const result = await outcome(
    poolFor(server.fetch).inspect(profile, new AbortController().signal),
  );
  return { server, result };
}

describe("MCP connection pool over Streamable HTTP", () => {
  it("initializes, lists the catalog with session headers and closes the session", async () => {
    const { server } = await inspectWith(
      { sessionId: "session-1" },
      httpProfile([
        { name: "accept", value: "text/plain" },
        { name: "mcp-session-id", value: "forged" },
      ]),
    );

    expect(server.requests.map((request) => request.body?.method ?? request.httpMethod)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "prompts/list",
      "resources/list",
      "DELETE",
    ]);
    for (const request of server.requests.slice(1)) {
      expect(request.headers["Mcp-Session-Id"]).toBe("session-1");
      expect(request.headers["MCP-Protocol-Version"]).toBe("2025-11-25");
    }
    expect(server.requests[0].headers["Mcp-Session-Id"]).toBeUndefined();
    expect(server.requests[0].headers.Accept).toBe("application/json, text/event-stream");
    expect(server.requests[0].headers.accept).toBeUndefined();

    const rejected = await inspectWith({
      sessionId: "session-2",
      results: { initialize: () => ({ protocolVersion: "1999-01-01", serverInfo: { name: "x" } }) },
    });
    expect(rejected.result.code).toBe("mcp-protocol-unsupported");
    expect(rejected.server.requests.at(-1)).toMatchObject({
      httpMethod: "DELETE",
      headers: { "Mcp-Session-Id": "session-2" },
    });

    const hostile = await inspectWith({ sessionId: "s\u00e9ance id" });
    expect(hostile.server.requests.some((request) => "Mcp-Session-Id" in request.headers)).toBe(
      false,
    );
  });

  it("does not list prompts for a server that does not declare them", async () => {
    const { server, result } = await inspectWith({ capabilities: { tools: {}, resources: {} } });

    expect(server.requests.some((request) => request.body?.method === "prompts/list")).toBe(false);
    expect(result).toMatchObject({ supports: { tools: true, prompts: false, resources: true } });
  });

  it("stops following an endless cursor at the page limit and marks the catalog truncated", async () => {
    const { server, result } = await inspectWith({
      capabilities: { tools: {} },
      results: {
        "tools/list": () => ({ tools: [{ name: "search" }], nextCursor: "again" }),
      },
    });

    expect(server.requests.filter((request) => request.body?.method === "tools/list")).toHaveLength(
      MCP_CATALOG_PAGE_LIMIT,
    );
    expect(result).toMatchObject({ truncated: true });

    const oversized = await inspectWith({
      capabilities: { tools: {} },
      results: {
        "tools/list": () => ({ tools: [], nextCursor: "c".repeat(MCP_STORED_TEXT_CHARS + 1) }),
      },
    });
    expect(oversized.result).toMatchObject({ truncated: true });
  });

  it("masks a secret the server echoes across the clipping boundary of the error text", async () => {
    const echo = `${"x".repeat(490)}${SECRET}`;
    const cases: Array<[string, () => Response, string]> = [
      ["status", () => new Response(echo, { status: 401 }), "mcp-unauthorized"],
      [
        "rpc",
        () =>
          new Response(
            JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: echo } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        "mcp-invalid-response",
      ],
    ];
    for (const [label, respond, code] of cases) {
      const server = createFakeMcpServer({ respond });
      const outcome = await new McpCatalogService(poolFor(server.fetch)).check(httpProfile());
      const message = outcome.ok ? "" : outcome.error.message;
      const fragments = Array.from({ length: SECRET.length - 3 }, (_, at) =>
        SECRET.slice(at, at + 4),
      );

      expect(outcome.ok ? "" : outcome.error.code, label).toBe(code);
      expect(message, label).toContain(MCP_ERROR_MESSAGES[code as "mcp-unauthorized"]);
      expect(message, label).toContain("x".repeat(40));
      expect(
        fragments.filter((fragment) => message.includes(fragment)),
        label,
      ).toEqual([]);
    }
  });

  it("reports a failed request as an unreachable server", async () => {
    const pool = poolFor(async () => {
      throw new TypeError("connect ECONNREFUSED");
    });

    const result = await outcome(pool.inspect(httpProfile(), new AbortController().signal));

    expect(result.code).toBe("mcp-unreachable");
    expect(result.message).toContain(MCP_ERROR_MESSAGES["mcp-unreachable"]);
  });

  it("gives up with a timeout when the server never answers", async () => {
    const pool = poolFor(() => new Promise<Response>(() => {}));

    const result = await runPastDeadline(MCP_CONNECT_TIMEOUT_MS, () =>
      outcome(pool.inspect(httpProfile(), new AbortController().signal)),
    );

    expect(result.code).toBe("mcp-timeout");
    expect(result.message).toBe(MCP_ERROR_MESSAGES["mcp-timeout"]);
  });

  it("refuses a stdio profile on a desktop pool without a process launcher", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const [profile] = readMcpServerProfiles([
      { id: "files", name: "Files", transport: { kind: "stdio", command: "npx" } },
    ]);

    const result = await outcome(poolFor(fetch).inspect(profile, new AbortController().signal));

    expect(result.code).toBe("mcp-platform-unsupported");
    expect(result.message).toBe(MCP_ERROR_MESSAGES["mcp-platform-unsupported"]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
