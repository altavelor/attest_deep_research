import { describe, expect, it } from "vitest";

import {
  applyMcpCheck,
  MCP_ERROR_MESSAGES,
  mcpResultFor,
  parseMcpInitialize,
  parseMcpMessages,
  parseMcpToolsPage,
  readMcpCatalogSnapshot,
  readMcpServerProfiles,
} from "@core/mcp";

function caught(run: () => unknown): { code?: string; message?: string } {
  try {
    run();
  } catch (error) {
    return error as { code?: string; message?: string };
  }
  return {};
}

describe("MCP protocol", () => {
  it("takes the result of the response with the requested id from an event stream", () => {
    const body = [
      ": keep-alive",
      'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}',
      "",
      "event: message",
      'data: {"jsonrpc":"2.0","id":7,',
      'data: "result":{"tools":[]}}',
      "",
    ].join("\n");

    const messages = parseMcpMessages(body, "text/event-stream; charset=utf-8");

    expect(mcpResultFor(messages, 7)).toEqual({ tools: [] });
  });

  it("rejects a body that is not valid JSON as an invalid response", () => {
    const error = caught(() => parseMcpMessages("{", "application/json"));

    expect(error.code).toBe("mcp-invalid-response");
    expect(error.message).toContain(MCP_ERROR_MESSAGES["mcp-invalid-response"]);
  });

  it("rejects a protocol version the client does not speak", () => {
    const error = caught(() =>
      parseMcpInitialize({ protocolVersion: "1999-01-01", serverInfo: { name: "x" } }),
    );

    expect(error.code).toBe("mcp-protocol-unsupported");
    expect(error.message).toBe("The MCP server uses an unsupported protocol version.");
  });

  it("drops a tool without a name alone and trusts only strictly true hints", () => {
    const page = parseMcpToolsPage({
      tools: [
        { description: "nameless" },
        { name: "search", annotations: { readOnlyHint: "true", destructiveHint: true } },
      ],
      nextCursor: "next",
    });

    expect(page.items).toMatchObject([
      { name: "search", readOnlyHint: false, destructiveHint: true },
    ]);
    expect(page.nextCursor).toBe("next");
  });

  it("keeps the last good catalog when a check fails", () => {
    const catalog = readMcpCatalogSnapshot({
      protocolVersion: "2025-11-25",
      serverInfo: { name: "tracker" },
      supports: {},
      checkedAt: "2026-01-01T00:00:00.000Z",
    })!;
    const [profile] = readMcpServerProfiles([
      {
        id: "a",
        name: "Tracker",
        transport: { kind: "streamable-http", url: "https://tracker.example/mcp" },
        catalog,
      },
    ]);
    const error = { code: "mcp-timeout", message: "late", at: "2026-01-02T00:00:00.000Z" };

    const failed = applyMcpCheck(profile, { ok: false, error });

    expect(failed.catalog).toEqual(catalog);
    expect(failed.lastCheckError).toEqual(error);
  });
});
