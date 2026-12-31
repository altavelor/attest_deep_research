import { OpenAiResponsesClient } from "@adapters/model-provider";
import { DEFAULT_PROVIDER_TIMEOUT_MS } from "@adapters/model-provider/common/http";
import { chunkedStream } from "../support/streams";
import { abortedPastDeadline } from "../support/timers";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

function streamResponse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) {
          const data = event === "[DONE]" ? "[DONE]" : JSON.stringify(event);
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        }
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

const png = {
  handle: "img_1",
  mimeType: "image/png" as const,
  base64: "AAAA",
  width: 4,
  height: 3,
};
const pngPart = { type: "input_image", image_url: "data:image/png;base64,AAAA" };

const tool = {
  type: "function" as const,
  function: {
    name: "search_index",
    description: "Search",
    parameters: { type: "object", properties: { query: { type: "string" } } },
  },
};

describe("OpenAiResponsesClient", () => {
  it("preserves the caller's abort reason", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Cancelled by user", "AbortError");
    const fetchMock = vi.fn(async () => {
      controller.abort(reason);
      throw new DOMException("The request was aborted.", "AbortError");
    });
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: fetchMock,
    });

    await expect(
      client.runRound({
        model: "gpt-5",
        messages: [{ role: "user", content: "Hello" }],
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
  });

  it("aborts a round after the default timeout unless its generation is untimed", async () => {
    for (const [generationTimeoutMs, aborted] of [
      [undefined, true],
      [null, false],
    ] as const) {
      const outcome = await abortedPastDeadline(DEFAULT_PROVIDER_TIMEOUT_MS, (fetch, signal) =>
        new OpenAiResponsesClient({ baseUrl: "http://x/v1", fetch, generationTimeoutMs }).runRound({
          model: "m",
          messages: [{ role: "user", content: "Hi" }],
          signal,
        }),
      );
      expect(outcome, String(generationTimeoutMs)).toBe(aborted);
    }
  });

  it("cancels the response body when the caller aborts mid-stream", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Cancelled by user", "AbortError");
    const onCancel = vi.fn();
    const delta = JSON.stringify({ type: "response.output_text.delta", delta: "Hel" });
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: vi
        .fn()
        .mockResolvedValue(new Response(chunkedStream([`data: ${delta}\n\n`], onCancel))),
    });

    await expect(
      client.runRound({
        model: "gpt-5",
        messages: [{ role: "user", content: "Hello" }],
        signal: controller.signal,
        onEvent: () => controller.abort(reason),
      }),
    ).rejects.toBe(reason);
    expect(onCancel).toHaveBeenCalledWith(reason);
  });

  it("maps native Responses payload and parses ordered text", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      streamResponse([
        {
          type: "response.reasoning.delta",
          output_index: 0,
          delta: "Inspect the labels. ",
        },
        {
          type: "response.reasoning_summary_text.delta",
          output_index: 0,
          summary_index: 1,
          delta: "Plan",
        },
        { type: "response.output_text.delta", delta: "Hel" },
        { type: "response.output_text.delta", delta: "lo" },
        {
          type: "response.completed",
          response: {
            id: "resp-secret",
            status: "completed",
            output: [
              {
                id: "msg-1",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: "Hello", annotations: [] }],
              },
            ],
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 7 },
              output_tokens: 4,
              output_tokens_details: { reasoning_tokens: 2 },
            },
          },
        },
      ]),
    );
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: fetchMock,
    });
    const deltas: string[] = [];
    const normalizedEvents: string[] = [];
    const result = await client.runRound({
      model: "gpt-5",
      messages: [
        { role: "system", content: "Be concise" },
        { role: "user", content: "Hi" },
      ],
      maxTokens: 100,
      onDelta: (delta) =>
        deltas.push(`${delta.type}:${delta.text}${delta.terminal ? ":terminal" : ""}`),
      onEvent: (event) => normalizedEvents.push(event.type),
    });

    expect(result).toMatchObject({
      items: [{ type: "text", text: "Hello" }],
      stopReason: "complete",
    });
    expect(result.usage).toEqual({
      inputTokens: 10,
      outputTokens: 4,
      reasoningTokens: 2,
      cachedInputTokens: 7,
    });
    expect(deltas).toEqual([
      "reasoningSummary:Inspect the labels. ",
      "reasoningSummary:Plan",
      "text:Hel",
      "text:lo",
    ]);
    expect(normalizedEvents).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "reasoning-end",
      "text-delta",
      "text-delta",
      "usage",
      "complete",
    ]);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toMatchObject({
      model: "gpt-5",
      instructions: "Be concise",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Hi" }],
        },
      ],
      max_output_tokens: 100,
      store: false,
      stream: true,
    });
    expect(body).not.toHaveProperty("reasoning");
    expect(body).not.toHaveProperty("include");
  });

  it("accepts the OpenRouter DONE sentinel after a terminal event", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      streamResponse([
        {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                id: "msg",
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "ok" }],
              },
            ],
          },
        },
        "[DONE]",
      ]),
    );
    const client = new OpenAiResponsesClient({
      baseUrl: "https://openrouter.ai/api/v1",
      fetch: fetchMock,
    });

    const onDelta = vi.fn();
    await expect(
      client.runRound({ model: "openai/o4-mini", messages: [], onDelta }),
    ).resolves.toMatchObject({ stopReason: "complete", items: [{ type: "text", text: "ok" }] });
    expect(onDelta).toHaveBeenCalledExactlyOnceWith({ type: "text", text: "ok", terminal: true });
  });

  it("surfaces bounded structured provider errors for failed probes", async () => {
    const client = new OpenAiResponsesClient({
      baseUrl: "https://openrouter.ai/api/v1",
      fetch: vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ error: { code: "invalid_request", message: "Invalid input item" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          ),
        ),
    });

    await expect(client.runRound({ model: "openai/o4-mini", messages: [] })).rejects.toMatchObject({
      code: "MODEL_PROVIDER_UNAVAILABLE",
      details: {
        status: 400,
        providerCode: "invalid_request",
        providerMessage: "Invalid input item",
      },
    });
  });

  it("preserves encrypted reasoning and provider call order across stateless continuation", async () => {
    const firstOutput = [
      {
        id: "rs-1",
        type: "reasoning",
        encrypted_content: "encrypted-sentinel",
        summary: ["Checked the synthetic tool requirement"],
      },
      {
        id: "fc-1",
        type: "function_call",
        call_id: "call-1",
        name: "search_index",
        arguments: '{"query":"one"}',
        status: "completed",
      },
      {
        id: "fc-2",
        type: "function_call",
        call_id: "call-2",
        name: "search_index",
        arguments: '{"query":"two"}',
        status: "completed",
      },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        streamResponse([
          { type: "response.completed", response: { status: "completed", output: firstOutput } },
        ]),
      )
      .mockResolvedValueOnce(
        streamResponse([
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                {
                  id: "msg-2",
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: "Done", annotations: [] }],
                },
              ],
            },
          },
        ]),
      );
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: fetchMock,
      reasoningEfforts: ["high"],
      reasoningSummary: true,
    });
    const first = await client.runRound({
      model: "gpt-5",
      messages: [{ role: "user", content: "Research", images: [png] }],
      tools: [tool],
      toolChoice: { type: "required" },
      parallelToolCalls: true,
      reasoning: { enabled: true, effort: "high", summary: "auto" },
    });
    const second = await client.runRound({
      model: "gpt-5",
      messages: [{ role: "user", content: "Research" }],
      tools: [tool],
      continuation: first.continuation,
      toolOutputs: [
        { callId: "call-2", output: "second" },
        { callId: "call-1", output: "first" },
      ],
      continuationMessages: [{ role: "user", content: "child results", images: [png, png] }],
      reasoning: { enabled: true, effort: "high", summary: "auto" },
    });

    expect(first.items.filter((item) => item.type === "toolCall")).toHaveLength(2);
    expect(first.items).toContainEqual({
      type: "reasoningSummary",
      text: "Checked the synthetic tool requirement",
    });
    expect(second.items).toEqual([{ type: "text", text: "Done" }]);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(firstBody).toMatchObject({
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "high", summary: "auto" },
      tool_choice: "required",
      parallel_tool_calls: true,
    });
    expect(firstBody.tools[0]).toMatchObject({
      type: "function",
      name: "search_index",
      strict: false,
    });
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(secondBody.input.slice(-3, -1)).toEqual([
      { type: "function_call_output", id: "fco_call-1", call_id: "call-1", output: "first" },
      { type: "function_call_output", id: "fco_call-2", call_id: "call-2", output: "second" },
    ]);
    expect(firstBody.input[0].content).toEqual([{ type: "input_text", text: "Research" }, pngPart]);
    expect(secondBody.input.at(-1).content).toEqual([
      { type: "input_text", text: "child results" },
      pngPart,
      pngPart,
    ]);
    expect(JSON.stringify(secondBody.input)).toContain("encrypted-sentinel");
    first.continuation?.dispose();
    second.continuation?.dispose();
  });

  it("sends neither tool choice nor parallel calls without a tool", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        streamResponse([
          { type: "response.completed", response: { status: "completed", output: [] } },
        ]),
      );
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: fetchMock,
    });
    await client.runRound({
      model: "gpt-5",
      messages: [{ role: "user", content: "answer" }],
      tools: [],
      toolChoice: { type: "none" },
      parallelToolCalls: false,
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).not.toHaveProperty("tools");
    expect(body).not.toHaveProperty("tool_choice");
    expect(body).not.toHaveProperty("parallel_tool_calls");
  });

  it("rejects a specific choice of an undefined tool before HTTP", async () => {
    const fetchMock = vi.fn();
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: fetchMock,
    });
    await expect(
      client.runRound({
        model: "gpt-5",
        messages: [{ role: "user", content: "answer" }],
        tools: [],
        toolChoice: { type: "specific", name: "missing" },
      }),
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_CAPABILITY",
      message: "Unknown specific tool: missing",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed for incomplete and truncated streams", async () => {
    const incomplete = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: vi.fn().mockResolvedValue(
        streamResponse([
          {
            type: "response.incomplete",
            response: {
              status: "incomplete",
              incomplete_details: { reason: "max_output_tokens" },
              output: [],
            },
          },
        ]),
      ),
    });
    await expect(incomplete.runRound({ model: "gpt-5", messages: [] })).resolves.toMatchObject({
      items: [],
      stopReason: "length",
    });

    const truncated = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: vi
        .fn()
        .mockResolvedValue(
          streamResponse([{ type: "response.output_text.delta", delta: "partial" }]),
        ),
    });
    await expect(truncated.runRound({ model: "gpt-5", messages: [] })).rejects.toMatchObject({
      code: "MODEL_PROVIDER_UNAVAILABLE",
      details: { reason: "responses-stream-truncated" },
    });
  });

  it("continues reasoning tool rounds when a provider omits encrypted content", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        streamResponse([
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                { id: "rs", type: "reasoning", summary: [] },
                {
                  id: "fc",
                  type: "function_call",
                  call_id: "call",
                  name: "search_index",
                  arguments: "{}",
                },
              ],
            },
          },
        ]),
      )
      .mockResolvedValueOnce(
        streamResponse([
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                {
                  id: "msg",
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "continued" }],
                },
              ],
            },
          },
        ]),
      );
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      fetch: fetchMock,
      reasoningEfforts: ["high"],
    });
    const first = await client.runRound({
      model: "gpt-5",
      messages: [],
      tools: [tool],
      reasoning: { enabled: true, effort: "high", summary: "off" },
    });
    const second = await client.runRound({
      model: "gpt-5",
      messages: [],
      tools: [tool],
      continuation: first.continuation,
      toolOutputs: [{ callId: "call", output: "ok" }],
      reasoning: { enabled: true, effort: "high", summary: "off" },
    });

    expect(second.items).toEqual([{ type: "text", text: "continued" }]);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).input).toContainEqual({
      id: "rs",
      type: "reasoning",
      summary: [],
    });
  });

  it("redacts Responses request bodies from debug logging", async () => {
    const logger = { logRequest: vi.fn(), logResponse: vi.fn(), logError: vi.fn() };
    const client = new OpenAiResponsesClient({
      baseUrl: "https://api.openai.com/v1",
      logger,
      fetch: vi.fn().mockResolvedValue(
        streamResponse([
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                {
                  id: "msg",
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "safe" }],
                },
              ],
            },
          },
        ]),
      ),
    });
    await client.runRound({
      model: "gpt-5",
      messages: [{ role: "user", content: "vault-content-sentinel" }],
    });

    expect(logger.logRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: "[redacted sensitive provider body]",
      }),
    );
    expect(JSON.stringify(logger.logRequest.mock.calls)).not.toContain("vault-content-sentinel");
  });
});
