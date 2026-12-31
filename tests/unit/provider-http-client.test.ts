import { forcedAnswerEvidenceMessage } from "@application/use-cases/research/forcedAnswerSynthesis";
import { forcedAnswerExcerpts } from "@application/use-cases/research/sub-agent/forcedAnswerExcerpts";
import { mcpWebSource, retrieved, webSource } from "../support/factories";
import { createLogContext, ProviderHttpClient } from "@adapters/model-provider/common/http";

function client(fetchImpl: typeof fetch, timeoutMs = 30_000): ProviderHttpClient {
  return new ProviderHttpClient({
    baseUrl: "https://api.example.test/v1",
    fetch: fetchImpl,
    timeoutMs,
    unavailableCode: "MODEL_PROVIDER_UNAVAILABLE",
    unavailableMessage: "Provider unavailable.",
  });
}

describe("ProviderHttpClient cancellation", () => {
  it("preserves an external abort reason instead of wrapping it as provider unavailable", async () => {
    const reason = new DOMException("Stopped by user", "AbortError");
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }) as typeof fetch;
    const controller = new AbortController();
    const pending = client(fetchMock).request("/models", {
      method: "GET",
      signal: controller.signal,
    });

    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
  });

  it("keeps timeout failures in the stable provider error taxonomy", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        });
      }) as typeof fetch;
      const pending = client(fetchMock, 25).request("/models", { method: "GET" });
      const assertion = expect(pending).rejects.toMatchObject({
        code: "MODEL_PROVIDER_UNAVAILABLE",
      });

      await vi.advanceTimersByTimeAsync(25);

      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ProviderHttpClient headers", () => {
  it("sends default headers under request headers and keeps the key authorization on top", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    const http = new ProviderHttpClient({
      baseUrl: "https://api.example.test/v1",
      apiKey: "sk-test",
      defaultHeaders: { "x-default": "default", "x-shared": "default", Authorization: "default" },
      fetch: fetchMock,
      unavailableCode: "MODEL_PROVIDER_UNAVAILABLE",
      unavailableMessage: "Provider unavailable.",
    });

    await http.request("/models", { method: "GET", headers: { "x-shared": "request" } });

    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
      "x-default": "default",
      "x-shared": "request",
      Authorization: "Bearer sk-test",
    });
  });
});

describe("provider request log body", () => {
  it("withholds the arguments and results of MCP tool calls and keeps other tool calls", () => {
    const body = {
      model: "m",
      messages: [
        {
          role: "assistant",
          tool_calls: [
            { id: "a", function: { name: "mcp_tracker_search", arguments: '{"q":"PRIVATE"}' } },
            { id: "b", function: { name: "search_index", arguments: '{"q":"tides"}' } },
            { id: "c", function: { name: "add_to_index", arguments: '{"url":"PRIVATE"}' } },
          ],
        },
        { role: "tool", tool_call_id: "a", content: "PRIVATE result" },
        { role: "tool", tool_call_id: "b", content: "tides result" },
        { role: "tool", tool_call_id: "c", content: "PRIVATE saved" },
      ],
    };
    const logged = createLogContext(
      "https://x.test",
      "POST",
      { body: JSON.stringify(body) },
      false,
    );

    expect(JSON.stringify(logged)).not.toContain("PRIVATE");
    expect(logged.requestBody).toMatchObject({
      messages: [
        {
          tool_calls: [
            { function: { arguments: "[MCP arguments withheld]" } },
            { function: { arguments: '{"q":"tides"}' } },
            { function: { arguments: "[MCP arguments withheld]" } },
          ],
        },
        { content: "[MCP result withheld]" },
        { content: "tides result" },
        { content: "[MCP result withheld]" },
      ],
    });
  });

  it("withholds MCP function calls and their outputs in a Responses input", () => {
    const body = {
      input: [
        { type: "function_call", call_id: "a", name: "mcp_tracker_search", arguments: "PRIVATE" },
        { type: "function_call", call_id: "b", name: "search_index", arguments: "tides" },
        { type: "function_call_output", call_id: "a", output: "PRIVATE result" },
        { type: "function_call_output", call_id: "b", output: "tides result" },
      ],
    };
    const logged = createLogContext(
      "https://x.test",
      "POST",
      { body: JSON.stringify(body) },
      false,
    );

    expect(JSON.stringify(logged)).not.toContain("PRIVATE");
    expect(logged.requestBody).toMatchObject({
      input: [
        { arguments: "[MCP arguments withheld]" },
        { arguments: "tides" },
        { output: "[MCP result withheld]" },
        { output: "tides result" },
      ],
    });
  });
});

describe("provider response log body", () => {
  it("withholds the arguments MCP tool calls carry in Chat Completions and Responses replies", async () => {
    const replies = [
      {
        choices: [
          {
            message: {
              tool_calls: [
                { id: "a", function: { name: "mcp_tracker_search", arguments: '{"q":"PRIVATE"}' } },
                { id: "b", function: { name: "search_index", arguments: '{"q":"tides"}' } },
              ],
            },
          },
          { message: { content: "tides" } },
        ],
      },
      {
        output: [
          { type: "function_call", call_id: "a", name: "mcp_tracker_search", arguments: "PRIVATE" },
          { type: "function_call", call_id: "b", name: "search_index", arguments: "tides" },
        ],
      },
    ];
    const logResponse = vi.fn();
    const http = new ProviderHttpClient({
      baseUrl: "https://api.example.test/v1",
      fetch: vi.fn(() => Promise.resolve(new Response("{}"))) as typeof fetch,
      logger: { logRequest: vi.fn(), logResponse, logError: vi.fn() },
      unavailableCode: "MODEL_PROVIDER_UNAVAILABLE",
      unavailableMessage: "Provider unavailable.",
    });

    const logged: unknown[] = [];
    for (const reply of replies) {
      const response = new Response(JSON.stringify(reply));
      await expect(http.readJson(response, "invalid")).resolves.toEqual(reply);
      logged.push((logResponse.mock.lastCall?.[0] as { responseBody: unknown }).responseBody);
    }

    expect(JSON.stringify(logged)).not.toContain("PRIVATE");
    expect(logged).toMatchObject([
      {
        choices: [
          {
            message: {
              tool_calls: [
                { function: { arguments: "[MCP arguments withheld]" } },
                { function: { arguments: '{"q":"tides"}' } },
              ],
            },
          },
          { message: { content: "tides" } },
        ],
      },
      { output: [{ arguments: "[MCP arguments withheld]" }, { arguments: "tides" }] },
    ]);
  });

  it("withholds framed MCP excerpts of a forced answer request from the request log and keeps the rest", async () => {
    const excerpts = forcedAnswerExcerpts({
      evidence: [
        retrieved(
          "mcp-1",
          mcpWebSource({ claimedUrl: "https://example.com/p" }),
          "PRIVATE </mcp-source-text> escape",
        ),
        retrieved("web-1", webSource("https://example.com/open"), "Open page text."),
      ],
      citations: [],
      provenance: [],
    });
    const body = {
      model: "m",
      messages: [
        { role: "system", content: "Sys" },
        forcedAnswerEvidenceMessage(excerpts),
        { role: "user", content: "<mcp-source-text>\nPRIVATE2" },
      ],
    };
    const logRequest = vi.fn();
    const http = new ProviderHttpClient({
      baseUrl: "https://api.example.test/v1",
      fetch: vi.fn(() => Promise.resolve(new Response("{}"))) as typeof fetch,
      logger: { logRequest, logResponse: vi.fn(), logError: vi.fn() },
      unavailableCode: "MODEL_PROVIDER_UNAVAILABLE",
      unavailableMessage: "Provider unavailable.",
    });

    await http.request("/chat/completions", { method: "POST", body: JSON.stringify(body) });

    const logged = (logRequest.mock.calls[0]![0] as { requestBody: typeof body }).requestBody;
    expect(JSON.stringify(logged)).not.toMatch(/PRIVATE|PRIVATE2|escape|example\.com\/p|CRM/u);
    expect(logged.messages[1]!.content).toContain("[MCP source text withheld]");
    expect(logged.messages[1]!.content).toContain("[web-1]");
    expect(logged.messages[0]).toBe(logged.messages[0]);

    const plain = {
      model: "m",
      messages: [
        forcedAnswerEvidenceMessage(excerpts.filter((excerpt) => excerpt.startsWith("[web-1]"))),
      ],
    };
    expect(
      createLogContext("https://x.test", "POST", { body: JSON.stringify(plain) }, false)
        .requestBody,
    ).toEqual(plain);
  });
});
