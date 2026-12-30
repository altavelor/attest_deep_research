import { MCP_PROTOCOL_VERSION } from "@core/mcp";

export interface FakeMcpRequest {
  httpMethod: string;
  headers: Record<string, string>;
  body?: { id?: number; method?: string; params?: Record<string, unknown> };
}

export interface FakeMcpScript {
  capabilities?: Record<string, unknown>;
  sessionId?: string;
  results?: Record<string, (params: Record<string, unknown> | undefined) => unknown>;
  respond?: (request: FakeMcpRequest) => Response | Promise<Response | undefined> | undefined;
}

/**
 * Builds a scripted Streamable HTTP MCP server behind a `fetch` function. It
 * answers `initialize` and the list methods with JSON, accepts notifications
 * and `DELETE`, and records every request it receives.
 */
export function createFakeMcpServer(script: FakeMcpScript = {}): {
  fetch: typeof fetch;
  requests: FakeMcpRequest[];
} {
  const requests: FakeMcpRequest[] = [];
  const results: Record<string, (params: Record<string, unknown> | undefined) => unknown> = {
    initialize: () => ({
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: script.capabilities ?? { tools: {}, prompts: {}, resources: {} },
      serverInfo: { name: "fake" },
    }),
    "tools/list": () => ({ tools: [] }),
    "prompts/list": () => ({ prompts: [] }),
    "resources/list": () => ({ resources: [] }),
    ...script.results,
  };
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const request: FakeMcpRequest = {
      httpMethod: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    };
    requests.push(request);
    const scripted = await script.respond?.(request);
    if (scripted) return scripted;
    const body = request.body;
    if (request.httpMethod !== "POST" || body?.id === undefined) {
      return new Response(null, { status: 202 });
    }
    const result = results[body.method ?? ""]?.(body.params);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (body.method === "initialize" && script.sessionId) {
      headers["Mcp-Session-Id"] = script.sessionId;
    }
    const message =
      result === undefined
        ? { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }
        : { jsonrpc: "2.0", id: body.id, result };
    return new Response(JSON.stringify(message), { status: 200, headers });
  };
  return { fetch, requests };
}
