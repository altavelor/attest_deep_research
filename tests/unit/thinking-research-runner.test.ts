import { ThinkingResearchRunner } from "@application/use-cases/research/ThinkingResearchRunner";
import { cutRoundMessage } from "@application/use-cases/research/thinkingCutRound";
import { ChatCompletionsRoundAdapter } from "@adapters/model-provider";
import { ResearchExecutionPolicy, WRAP_UP_ROUNDS_LEFT, wrapUpNotice } from "@core/research";
import { Tool, toolFailure } from "@core/agent";
import { ThinkingToolRoundExecutor } from "@application/use-cases/research/ThinkingToolRoundExecutor";
import { ToolManager } from "@application/tools/ToolManager";
import {
  ChatMessage,
  ChatModelProvider,
  ChatRequest,
  ChatResponseChunk,
  ModelRoundProvider,
  ModelRoundRequest,
  ModelRoundResult,
  ProviderContinuationState,
} from "@core/agent";
import { eventually, settle } from "../support/async";

class ScriptedProvider implements ChatModelProvider {
  readonly requests: ChatRequest[] = [];
  constructor(private readonly rounds: ChatResponseChunk[][]) {}
  async listModels() {
    return ["m"];
  }
  async *streamChat(request: ChatRequest) {
    this.requests.push(request);
    for (const chunk of this.rounds.shift() ?? []) yield chunk;
  }
}

function tool(
  name: string,
  execute = vi.fn().mockResolvedValue({ ok: true, value: { results: [] } }),
) {
  const handler: Tool<Record<string, unknown>, unknown> = {
    definition: {
      type: "function",
      function: { name, description: name, parameters: { type: "object", properties: {} } },
    },
    parseInput: (value) => ({ ok: true, value }),
    execute,
  };
  return { handler, execute };
}

function policy(requiredTools: string[]): ResearchExecutionPolicy {
  return {
    strategy: "thinking",
    reason: "thinking-eligible",
    requiredTools,
    bootstrapChoice:
      requiredTools.length === 1
        ? { type: "specific", name: requiredTools[0] }
        : { type: "required" },
    parallelToolCalls: requiredTools.length > 1,
    supportsSpecificChoice: true,
  };
}

function progressingPageReads() {
  const search = tool(
    "search_index",
    vi.fn().mockResolvedValue({ ok: true, value: { results: [{ evidenceId: "index-1" }] } }),
  );
  const fetch = tool(
    "fetch_web_page",
    vi.fn().mockResolvedValue({ ok: true, value: { evidenceId: "e1", content: "page text" } }),
  );
  const continuation: ProviderContinuationState = {
    provider: "openai-compatible",
    dispose: vi.fn(),
  };
  const requests: ModelRoundRequest[] = [];
  const modelRound: ModelRoundProvider = {
    listModels: async () => ["m"],
    async runRound(request) {
      requests.push(request);
      if (request.toolChoice?.type === "none") {
        return { items: [{ type: "text", text: "final" }], stopReason: "complete", continuation };
      }
      const id = String(requests.length);
      const call =
        requests.length === 1
          ? { id, name: "search_index", arguments: { query: "q" } }
          : { id, name: "fetch_web_page", arguments: { resultId: id } };
      return {
        items: [
          {
            type: "toolCall",
            call,
          },
        ],
        stopReason: "tool_calls",
        continuation,
      };
    },
  };
  const options = {
    modelRound,
    model: "m",
    messages: [{ role: "user" as const, content: "q" }],
    tools: new ToolManager([search.handler, fetch.handler]),
    policy: policy(["search_index"]),
    maxRounds: 3,
  };
  return { options, fetch, requests, continuation };
}

describe("ThinkingResearchRunner", () => {
  it("keeps Responses continuation outside the message transcript and carries child results in it", async () => {
    const search = tool("search_index");
    const continuation: ProviderContinuationState = {
      provider: "openai-compatible",
      dispose: vi.fn(),
    };
    const requests: ModelRoundRequest[] = [];
    const acks: number[] = [];
    const roundProvider: ModelRoundProvider = {
      listModels: async () => ["m"],
      runRound: vi.fn(async (request: ModelRoundRequest) => {
        requests.push(request);
        return requests.length === 1
          ? {
              items: [
                {
                  type: "toolCall" as const,
                  call: { id: "call-1", name: "search_index", arguments: {} },
                },
              ],
              continuation,
              stopReason: "tool_calls" as const,
            }
          : { items: [{ type: "text" as const, text: "final" }], stopReason: "complete" as const };
      }),
    };
    const result = await new ThinkingResearchRunner({
      modelRound: roundProvider,
      model: "m",
      messages: [{ role: "user", content: "q" }],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
      roundHooks: {
        beforeModelRound: async () => (requests.length === 1 ? "child results" : null),
        afterRoundAccepted: () => void acks.push(requests.length),
        beforeFinalize: async () => "ready",
      },
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: "final" });
    expect(requests[1].continuationMessages).toEqual([{ role: "user", content: "child results" }]);
    expect(acks).toEqual([1, 2]);
    expect(requests[1].continuation).toBe(continuation);
    expect(requests[1].toolOutputs?.[0]).toMatchObject({ callId: "call-1" });
    expect(requests[1].messages).toEqual([{ role: "user", content: "q" }]);
  });

  it.each([
    ["in the transcript", false],
    ["in the continuation messages", true],
  ])(
    "sends a picture queued by a tool once, before the next model call, %s",
    async (_, resumed) => {
      const picture: ChatMessage = {
        role: "user",
        content: "pictures",
        images: [{ handle: "img_1", mimeType: "image/png", base64: "AAAA", width: 4, height: 3 }],
      };
      const queued: ChatMessage[] = [];
      const search = tool(
        "search_index",
        vi.fn(async () => {
          if (queued.length === 0) queued.push(picture);
          return { ok: true as const, value: { results: [] } };
        }),
      );
      const requests: ModelRoundRequest[] = [];
      const modelRound: ModelRoundProvider = {
        listModels: async () => ["m"],
        runRound: async (request) => {
          requests.push({ ...request, messages: [...request.messages] });
          return requests.length < 3
            ? {
                items: [
                  {
                    type: "toolCall" as const,
                    call: { id: `c${requests.length}`, name: "search_index", arguments: {} },
                  },
                ],
                stopReason: "tool_calls" as const,
                ...(resumed
                  ? { continuation: { provider: "openai-compatible", dispose() {} } }
                  : {}),
              }
            : {
                items: [{ type: "text" as const, text: "final" }],
                stopReason: "complete" as const,
              };
        },
      };

      const result = await new ThinkingResearchRunner({
        modelRound,
        model: "m",
        messages: [{ role: "user", content: "q" }],
        tools: new ToolManager([search.handler]),
        policy: policy(["search_index"]),
        roundHooks: {
          beforeModelRound: async () => (requests.length === 1 ? "child results" : null),
          afterRoundAccepted: () => {},
          beforeFinalize: async () => "ready",
        },
        imageDelivery: { take: () => queued.shift() },
      }).run();

      const second = requests[1]!;
      const tail = resumed ? (second.continuationMessages ?? []) : second.messages.slice(-2);
      expect(tail.map((message) => message.content)).toEqual(["child results", "pictures"]);
      expect(resumed ? second.toolOutputs : second.messages.at(-3)).toMatchObject(
        resumed ? [{ callId: "c1" }] : { role: "tool", toolCallId: "c1" },
      );
      const marked = result.promptRounds[1]!.messages.find((message) => message.images === 1);
      expect(marked).toEqual({ role: "user", chars: "pictures".length, images: 1 });
      const sent = requests.map((request) => ({
        transcript: request.messages.filter((message) => message === picture).length,
        resumed: (request.continuationMessages ?? []).filter((message) => message === picture)
          .length,
      }));
      expect(sent).toEqual(
        resumed
          ? [
              { transcript: 0, resumed: 0 },
              { transcript: 0, resumed: 1 },
              { transcript: 0, resumed: 0 },
            ]
          : [
              { transcript: 0, resumed: 0 },
              { transcript: 1, resumed: 0 },
              { transcript: 1, resumed: 0 },
            ],
      );
    },
  );

  it("runs an identical fetch_images call again instead of replaying its cached result", async () => {
    const view = tool("fetch_images");
    let rounds = 0;
    const modelRound: ModelRoundProvider = {
      listModels: async () => ["m"],
      runRound: async () =>
        ++rounds < 3
          ? {
              items: [
                {
                  type: "toolCall" as const,
                  call: {
                    id: `v${rounds}`,
                    name: "fetch_images",
                    arguments: { imageIds: ["img_1"] },
                  },
                },
              ],
              stopReason: "tool_calls" as const,
            }
          : { items: [{ type: "text" as const, text: "final" }], stopReason: "complete" as const },
    };

    const result = await new ThinkingResearchRunner({
      modelRound,
      model: "m",
      messages: [{ role: "user", content: "q" }],
      tools: new ToolManager([view.handler]),
      policy: policy([]),
    }).run();

    expect(view.execute).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: true, duplicateCalls: 0 });
  });

  it("carries a review in the continuation messages, and skips it once the continuation is gone", async () => {
    const continuation: ProviderContinuationState = {
      provider: "openai-compatible",
      dispose: vi.fn(),
    };
    const text = (value: string): ModelRoundResult => ({
      items: [{ type: "text", text: value }],
      stopReason: "complete",
    });
    async function run(afterDraft: ProviderContinuationState | undefined) {
      const requests: ModelRoundRequest[] = [];
      const replies: ModelRoundResult[] = [
        {
          items: [{ type: "toolCall", call: { id: "1", name: "search_index", arguments: {} } }],
          stopReason: "tool_calls",
          continuation,
        },
        { ...text("draft"), continuation: afterDraft },
        text("corrected"),
      ];
      const result = await new ThinkingResearchRunner({
        modelRound: {
          listModels: async () => ["m"],
          runRound: async (request) => {
            requests.push(request);
            return replies[requests.length - 1]!;
          },
        },
        model: "m",
        messages: [{ role: "user", content: "q" }],
        tools: new ToolManager([tool("search_index").handler]),
        policy: policy(["search_index"]),
        reviewAnswer: () => "open the cited page",
      }).run();
      return { result, requests };
    }

    const kept = await run(continuation);
    expect(kept.result).toMatchObject({ ok: true, answerText: "corrected" });
    expect(kept.requests[2]!.continuationMessages).toEqual([
      { role: "user", content: "open the cited page" },
    ]);
    expect(kept.requests[2]!.messages).toEqual([{ role: "user", content: "q" }]);

    const dropped = await run(undefined);
    expect(dropped.result).toMatchObject({ ok: true, answerText: "draft" });
    expect(dropped.requests).toHaveLength(2);
  });

  it("never acknowledges delivered child results of a round the provider failed", async () => {
    const accepted = vi.fn();
    const result = await new ThinkingResearchRunner({
      modelRound: {
        listModels: async () => ["m"],
        runRound: async () => ({ items: [], stopReason: "error" as const }),
      },
      model: "m",
      messages: [{ role: "user", content: "q" }],
      tools: new ToolManager([]),
      policy: policy([]),
      roundHooks: {
        beforeModelRound: async () => "child results",
        afterRoundAccepted: accepted,
        beforeFinalize: async () => "ready",
      },
    }).run();

    expect(result).toMatchObject({
      ok: false,
      reason: "provider-error",
      deliveredResults: ["child results"],
    });
    expect(accepted).not.toHaveBeenCalled();
  });

  it("attributes streamed reasoning segments to their round and phase", async () => {
    const search = tool("search_index");
    const roundProvider: ModelRoundProvider = {
      listModels: async () => ["m"],
      runRound: vi.fn(async (request: ModelRoundRequest) => {
        const isFirst =
          (roundProvider.runRound as ReturnType<typeof vi.fn>).mock.calls.length === 1;
        if (isFirst) {
          request.onDelta?.({ type: "reasoningSummary", segmentId: "s", text: "plan it" });
          return {
            items: [
              { type: "toolCall" as const, call: { id: "1", name: "search_index", arguments: {} } },
            ],
            stopReason: "tool_calls" as const,
          };
        }
        request.onDelta?.({ type: "reasoningSummary", segmentId: "s", text: "done now" });
        return {
          items: [{ type: "text" as const, text: "final" }],
          stopReason: "complete" as const,
        };
      }),
    };
    const result = await new ThinkingResearchRunner({
      modelRound: roundProvider,
      model: "m",
      messages: [{ role: "user", content: "q" }],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
    }).run();

    expect(result.ok).toBe(true);
    expect(result.reasoningSegments).toEqual([
      { segmentId: "round-1-s", round: 1, phase: "bootstrap", chars: "plan it".length },
      { segmentId: "round-2-s", round: 2, phase: "research", chars: "done now".length },
    ]);
  });

  it("accepts only terminal text after successful mandatory execution", async () => {
    const search = tool("search_index");
    const provider = new ScriptedProvider([
      [
        {
          content: "discard me",
          isComplete: true,
          toolCalls: [{ id: "1", name: "search_index", arguments: {} }],
        },
      ],
      [{ content: "final answer", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [{ role: "user", content: "q" }],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
      maxRounds: 3,
      finalAnswerRound: true,
    }).run();
    expect(result).toMatchObject({
      ok: true,
      answerText: "final answer",
      satisfiedTools: ["search_index"],
    });

    expect(result).not.toHaveProperty("finalRoundForced");
    expect(provider.requests.map((request) => request.toolChoice)).toEqual([
      { type: "specific", name: "search_index" },
      { type: "auto" },
    ]);
  });

  it("sends a review of a usable draft back once and accepts the corrected reply", async () => {
    async function run(draft: string) {
      const provider = new ScriptedProvider([
        [{ content: draft, isComplete: true }],
        [{ content: "corrected", isComplete: true }],
      ]);
      const reviewAnswer = vi.fn().mockReturnValue("open the cited page");
      const classified: [number, string][] = [];
      const result = await new ThinkingResearchRunner({
        modelRound: new ChatCompletionsRoundAdapter(provider),
        model: "m",
        messages: [{ role: "user", content: "q" }],
        tools: new ToolManager([tool("search_index").handler]),
        policy: policy([]),
        maxRounds: 5,
        finalAnswerRound: true,
        reviewAnswer,
        onRoundClassified: (round, classification) => void classified.push([round, classification]),
      }).run();
      return { result, provider, reviewAnswer, classified };
    }

    const reviewed = await run("draft");
    expect(reviewed.result).toMatchObject({ ok: true, answerText: "corrected", rounds: 2 });
    expect(reviewed.provider.requests[1]!.messages.slice(1)).toEqual([
      { role: "assistant", content: "draft" },
      { role: "user", content: "open the cited page" },
    ]);
    expect(reviewed.reviewAnswer.mock.calls).toEqual([[{ answerText: "draft", roundsLeft: 4 }]]);
    expect(reviewed.classified).toEqual([
      [1, "intermediate"],
      [2, "final"],
    ]);

    const blank = await run(" ");
    expect(blank.reviewAnswer).not.toHaveBeenCalled();
  });

  it("returns the reviewed draft when the later rounds give no answer, unless cancelled", async () => {
    const text = (value: string): ModelRoundResult => ({
      items: [{ type: "text", text: value }],
      stopReason: "complete",
    });
    const error: ModelRoundResult = { items: [], stopReason: "error" };
    async function run(afterReview: (controller: AbortController) => ModelRoundResult) {
      const controller = new AbortController();
      let requests = 0;
      return new ThinkingResearchRunner({
        modelRound: {
          listModels: async () => ["m"],
          runRound: async () => {
            requests += 1;
            return requests === 1 ? text("draft") : afterReview(controller);
          },
        },
        model: "m",
        messages: [{ role: "user", content: "q" }],
        tools: new ToolManager([]),
        policy: policy([]),
        signal: controller.signal,
        reviewAnswer: () => "open the cited page",
      }).run();
    }

    for (const reply of [error, text(" ")]) {
      expect(await run(() => reply)).toMatchObject({
        ok: true,
        answerText: "draft",
        rounds: 2,
        restoredDraft: true,
      });
    }

    const stopped = await run((controller) => {
      controller.abort();
      return error;
    });
    const aborted = await run(() => {
      throw new DOMException("Stopped", "AbortError");
    });
    expect(stopped).toMatchObject({ ok: false, reason: "provider-error" });
    expect(aborted).toMatchObject({ ok: false, reason: "cancelled" });
  });

  it("records an incremental prompt delta per round", async () => {
    const search = tool("search_index");
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "call-1", name: "search_index", arguments: {} }],
        },
      ],
      [{ content: "final answer", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [
        { role: "system", content: "sys prompt" },
        { role: "user", content: "q" },
      ],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
    }).run();

    expect(result.ok).toBe(true);
    expect(result.promptRounds).toHaveLength(2);

    expect(result.promptRounds[0]).toMatchObject({
      round: 1,
      toolChoice: JSON.stringify({ type: "specific", name: "search_index" }),
      messages: [
        { role: "system", content: "sys prompt" },
        { role: "user", content: "q" },
      ],
    });

    const round2 = result.promptRounds[1];
    expect(round2.round).toBe(2);
    expect(round2.messages.map((m) => m.role)).toEqual(["assistant", "tool"]);
    expect(round2.messages[0].toolCallNames).toEqual(["search_index"]);
    expect(round2.messages[1].toolCallId).toBe("call-1");
    expect(round2.messages[1].content).toBeUndefined();
    expect(round2.messages[1].chars).toBeGreaterThan(0);
  });

  it("uses the last round for a mandatory repair and fails for multiple missing tools", async () => {
    const search = tool("search_index");
    const repairProvider = new ScriptedProvider([
      [{ content: "premature", isComplete: true }],
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "2", name: "search_index", arguments: {} }],
        },
      ],
    ]);
    const repaired = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(repairProvider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
      maxRounds: 2,
      finalAnswerRound: true,
    }).run();
    expect(repaired).toMatchObject({
      ok: false,
      reason: "model-round-limit-exceeded",
      repairedTools: ["search_index"],
    });
    expect(repairProvider.requests[1].toolChoice).toEqual({
      type: "specific",
      name: "search_index",
    });

    const failed = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(
        new ScriptedProvider([[{ content: "no tools", isComplete: true }]]),
      ),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler, tool("search_web").handler]),
      policy: policy(["search_index", "search_web"]),
    }).run();
    expect(failed).toMatchObject({ ok: false, reason: "multiple-mandatory-tools-unresolved" });
  });

  it.each([
    {
      description: "resumes research after repairing an omitted tool within the result budget",
      finalAnswerRound: false,
      maxResultChars: 500,
      answerToolChoice: "auto",
    },
    {
      description:
        "answers in the reserved round after repairing an omitted tool over the result budget",
      finalAnswerRound: true,
      maxResultChars: 50,
      answerToolChoice: "none",
    },
  ])("$description", async ({ finalAnswerRound, maxResultChars, answerToolChoice }) => {
    const search = tool(
      "search_index",
      vi.fn().mockResolvedValue({ ok: true, value: { results: [{ text: "x".repeat(100) }] } }),
    );
    const provider = new ScriptedProvider([
      [{ content: "premature", isComplete: true }],
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "repair", name: "search_index", arguments: {} }],
        },
      ],
      [{ content: "answer after repair", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
      maxResultChars,
      maxRounds: 3,
      finalAnswerRound,
    }).run();

    expect(result).toMatchObject({
      ok: true,
      answerText: "answer after repair",
      repairedTools: ["search_index"],
    });
    expect(result.ok && result.finalRoundForced).toBe(finalAnswerRound ? true : undefined);
    expect(provider.requests.slice(1).map((request) => request.toolChoice)).toEqual([
      { type: "specific", name: "search_index" },
      { type: answerToolChoice },
    ]);
  });

  it("reuses duplicate results while counting calls", async () => {
    const search = tool(
      "search_index",
      vi.fn().mockResolvedValue(toolFailure("web-fetch-http", "Bad.", false, { status: 503 })),
    );
    const call = { id: "1", name: "search_index", arguments: { query: "x" } };
    const provider = new ScriptedProvider([
      [{ content: "", isComplete: true, toolCalls: [call] }],
      [{ content: "", isComplete: true, toolCalls: [{ ...call, id: "2" }] }],
      [{ content: "done", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy([]),
    }).run();
    expect(result).toMatchObject({ ok: true, totalCalls: 2, duplicateCalls: 1 });
    expect(search.execute).toHaveBeenCalledTimes(1);
    expect(result.ok && result.diagnostics[1]).toMatchObject({
      reason: "duplicate-result-reused",
      errorCode: "web-fetch-http",
      errorStatus: 503,
    });
  });

  it("retries direct reads after an evidence capacity refusal and still counts duplicate results", async () => {
    const refusal = toolFailure("web-result-capacity", "Capacity occupied.", false, {
      status: 503,
      contentType: "application/json",
      url: "https://example.com/secret",
    });
    const fetch = tool(
      "fetch_url",
      vi
        .fn()
        .mockResolvedValueOnce(refusal)
        .mockResolvedValueOnce(refusal)
        .mockResolvedValue({ ok: true, value: { evidenceId: "web:example", content: "Page" } }),
    );
    const runner = new ThinkingToolRoundExecutor({
      tools: new ToolManager([fetch.handler]),
      maxResultChars: 10_000,
      maxParallelSubAgents: 1,
      maxParallelToolCalls: 1,
    });

    const outcomes = [];
    for (let round = 1; round <= 4; round += 1) {
      const call = {
        id: String(round),
        name: "fetch_url",
        arguments: { url: "https://example.com" },
      };
      outcomes.push(
        (
          await runner.execute({
            calls: [call],
            round,
            phase: "research",
            requiredTools: new Set(),
            satisfiedTools: new Set(),
            continuation: false,
            forceSynthesis: false,
          })
        ).toolMessages[0]?.content,
      );
    }

    expect(outcomes).toEqual([
      expect.stringContaining("web-result-capacity"),
      expect.stringContaining("web-result-capacity"),
      expect.stringContaining("web:example"),
      expect.stringContaining("web:example"),
    ]);
    expect(fetch.execute).toHaveBeenCalledTimes(3);
    expect(runner.totalCalls).toBe(4);
    expect(runner.duplicateCalls).toBe(2);
    const [refused, , fetched] = runner.diagnostics;
    expect(refused).toMatchObject({
      status: "failed",
      errorCode: "web-result-capacity",
      errorStatus: 503,
      errorContentType: "application/json",
    });
    expect(JSON.stringify(refused)).not.toContain("secret");
    expect(fetched).not.toHaveProperty("errorCode");
  });

  it.each([
    ["pages", 0, 0],
    ["vault-and-pages", 2, 2],
  ] as const)(
    "judges a search of %s by new evidence, reruns it and counts reads as content",
    async (pageScope, maxSearchCalls, counted) => {
      let searches = 0;
      const search = tool(
        "search_index",
        vi.fn(async () => ({ ok: true, value: { searched: ++searches, results: [] } })),
      );
      const read = tool(
        "read_index_chunk",
        vi.fn(async () => ({ ok: true, value: { chunks: [{ chunkId: "c" }] } })),
      );
      const section = tool(
        "read_index_section",
        vi.fn(async () => ({ ok: true, value: { chunks: [{ chunkId: "c" }] } })),
      );
      let loads = 0;
      const load = tool(
        "load_web_pages",
        vi.fn(async () => ({ ok: true, value: { loads: ++loads } })),
      );
      const runner = new ThinkingToolRoundExecutor({
        tools: new ToolManager([
          { ...search.handler, pageScope },
          { ...read.handler, pageScope },
          { ...section.handler, pageScope },
          load.handler,
        ]),
        maxResultChars: 10_000,
        maxParallelSubAgents: 1,
        maxParallelToolCalls: 1,
        maxSearchCalls,
      });
      const stalled = async (round: number, name: string, query: string) =>
        (
          await runner.execute({
            calls: [{ id: String(round), name, arguments: { query } }],
            round,
            phase: "research",
            requiredTools: new Set(),
            satisfiedTools: new Set(),
            continuation: false,
            forceSynthesis: false,
          })
        ).noProgress;

      expect(await stalled(1, "search_index", "a")).toBe(true);
      expect(await stalled(2, "search_index", "a")).toBe(true);
      expect(await stalled(3, "read_index_chunk", "a")).toBe(false);
      expect(await stalled(4, "read_index_chunk", "b")).toBe(false);
      expect(await stalled(5, "read_index_section", "a")).toBe(false);
      expect(await stalled(6, "load_web_pages", "a")).toBe(false);
      expect(await stalled(7, "load_web_pages", "a")).toBe(false);
      expect(load.execute).toHaveBeenCalledTimes(2);

      expect(search.execute).toHaveBeenCalledTimes(2);
      expect(runner.searchCalls).toBe(counted);
      expect(runner.diagnostics[0]!.resultPreview).toBe("[redacted tool content]");
    },
  );

  it.each(["read_page_range", "list_page_links"])(
    "runs %s again for the same arguments and counts only an unchanged result as a duplicate",
    async (name) => {
      const execute = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, value: { text: "A" } })
        .mockResolvedValueOnce({ ok: true, value: { text: "A" } })
        .mockResolvedValueOnce({ ok: true, value: { text: "B" } });
      const read = tool(name, execute);
      const call = (id: string) => ({
        id,
        name,
        arguments: { resultId: "r", offset: 0 },
      });
      const provider = new ScriptedProvider([
        [{ content: "", isComplete: true, toolCalls: [call("1")] }],
        [{ content: "", isComplete: true, toolCalls: [call("2")] }],
        [{ content: "", isComplete: true, toolCalls: [call("3")] }],
        [{ content: "done", isComplete: true }],
      ]);
      const result = await new ThinkingResearchRunner({
        modelRound: new ChatCompletionsRoundAdapter(provider),
        model: "m",
        messages: [],
        tools: new ToolManager([read.handler]),
        policy: policy([name]),
      }).run();

      expect(result).toMatchObject({ ok: true, totalCalls: 3, duplicateCalls: 1 });
      expect(execute).toHaveBeenCalledTimes(3);
    },
  );

  it("treats new portions of an already known page as progress", async () => {
    const search = tool(
      "search_index",
      vi.fn().mockResolvedValue({ ok: true, value: { results: [{ evidenceId: "e1" }] } }),
    );
    let portion = 0;
    const read = tool(
      "read_page_range",
      vi.fn().mockImplementation(async () => ({
        ok: true,
        value: { evidenceId: "e1", text: `portion ${(portion += 1)}` },
      })),
    );
    const step = (id: string, name: string, args: Record<string, unknown>) => [
      { content: "", isComplete: true, toolCalls: [{ id, name, arguments: args }] },
    ];
    const provider = new ScriptedProvider([
      step("1", "search_index", { query: "a" }),
      step("2", "read_page_range", { resultId: "r", offset: 0 }),
      step("3", "read_page_range", { resultId: "r", offset: 8_000 }),
      [{ content: "done", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler, read.handler]),
      policy: policy(["search_index"]),
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: "done" });
    expect(provider.requests[3].toolChoice).not.toEqual({ type: "none" });
  });

  it("executes one real retry for a retryable mandatory failure", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "temporary", message: "retry", retryable: true },
      })
      .mockResolvedValueOnce({ ok: true, value: { results: [] } });
    const search = tool("search_index", execute);
    const call = { id: "1", name: "search_index", arguments: { query: "x" } };
    const provider = new ScriptedProvider([
      [{ content: "", isComplete: true, toolCalls: [call] }],
      [{ content: "", isComplete: true, toolCalls: [{ ...call, id: "2" }] }],
      [{ content: "done", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
    }).run();
    expect(result).toMatchObject({ ok: true, repairedTools: ["search_index"], duplicateCalls: 0 });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls.map((call) => call[1]?.round)).toEqual([1, 2]);
  });

  it("stops gathering and synthesizes when distinct queries surface no new evidence", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ ok: true, value: { results: [{ evidenceId: "e1", chunkId: "e1" }] } });
    const search = tool("search_index", execute);
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "1", name: "search_index", arguments: { query: "a" } }],
        },
      ],
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "2", name: "search_index", arguments: { query: "b" } }],
        },
      ],
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "3", name: "search_index", arguments: { query: "c" } }],
        },
      ],
      [{ content: "synthesized", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_index"]),
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: "synthesized" });
    expect(execute).toHaveBeenCalledTimes(3);
    expect(provider.requests[3].toolChoice).toEqual({ type: "none" });
  });

  it("loop-detected still fails when a mandatory tool is unsatisfied", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { code: "x", message: "no", retryable: false } });
    const search = tool("search_web", execute);
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "1", name: "search_web", arguments: { query: "a" } }],
        },
      ],
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "2", name: "search_web", arguments: { query: "b" } }],
        },
      ],
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "3", name: "search_web", arguments: { query: "c" } }],
        },
      ],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy(["search_web"]),
    }).run();
    expect(result).toMatchObject({ ok: false });
  });

  it("synthesizes from gathered evidence when the result budget is exhausted", async () => {
    const huge = "x".repeat(200);
    const search = tool(
      "search_web",
      vi
        .fn()
        .mockResolvedValue({ ok: true, value: { results: [{ evidenceId: "e1", text: huge }] } }),
    );
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "1", name: "search_web", arguments: { query: "a" } }],
        },
      ],
      [{ content: "synthesized answer", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy([]),
      maxResultChars: 50,
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: "synthesized answer" });

    const synthesisRequest = provider.requests[1];
    expect(synthesisRequest.toolChoice).toEqual({ type: "none" });
    const toolMessage = synthesisRequest.messages.find((m) => m.role === "tool");
    expect(toolMessage?.content).not.toContain(huge);
    expect(
      synthesisRequest.messages.some(
        (m) => m.role === "user" && /stop calling tools/i.test(String(m.content)),
      ),
    ).toBe(true);
  });

  it("only appends to the prompt prefix and keeps one tool set across rounds", async () => {
    const search = tool(
      "search_web",
      vi.fn().mockResolvedValue({ ok: true, value: { results: [{ text: "y".repeat(40) }] } }),
    );
    const seen: Array<Pick<ModelRoundRequest, "messages" | "tools">> = [];
    const roundProvider: ModelRoundProvider = {
      listModels: async () => ["m"],
      runRound: vi.fn(async (request: ModelRoundRequest) => {
        seen.push(structuredClone({ messages: request.messages, tools: request.tools }));
        return seen.length < 3
          ? {
              items: [
                {
                  type: "toolCall" as const,
                  call: {
                    id: `c${seen.length}`,
                    name: "search_web",
                    arguments: { q: seen.length },
                  },
                },
              ],
              stopReason: "tool_calls" as const,
            }
          : { items: [{ type: "text" as const, text: "final" }], stopReason: "complete" as const };
      }),
    };
    const result = await new ThinkingResearchRunner({
      modelRound: roundProvider,
      model: "m",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "q" },
      ],
      tools: new ToolManager([search.handler, tool("read_note").handler]),
      policy: policy(["search_web"]),
      maxResultChars: 100,
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: "final" });
    expect(seen).toHaveLength(3);
    expect(seen[0].tools).toHaveLength(2);
    expect(seen[2].messages.at(-1)?.content).toMatch(/stop calling tools/i);
    for (let index = 1; index < seen.length; index += 1) {
      const previous = seen[index - 1].messages;
      expect(seen[index].messages.length).toBeGreaterThan(previous.length);
      expect(seen[index].messages.slice(0, previous.length)).toEqual(previous);
      expect(seen[index].tools).toEqual(seen[0].tools);
    }
  });

  it("leaves the last round available for tool calls when no answer round is reserved", async () => {
    const { options, fetch, requests } = progressingPageReads();

    const result = await new ThinkingResearchRunner(options).run();

    expect(result).toMatchObject({ ok: false, reason: "model-round-limit-exceeded", rounds: 3 });
    expect(requests[2].toolChoice).toEqual({ type: "auto" });
    expect(fetch.execute).toHaveBeenCalledTimes(2);
  });

  it("reserves the last continuation round for an answer and delivers a synthesis nudge", async () => {
    const { options, fetch, requests, continuation } = progressingPageReads();

    const result = await new ThinkingResearchRunner({
      ...options,
      finalAnswerRound: true,
      roundHooks: {
        beforeModelRound: async () => (requests.length === 2 ? "child results" : null),
        afterRoundAccepted: () => {},
        beforeFinalize: async () => "ready",
      },
    }).run();

    expect(result).toMatchObject({
      ok: true,
      answerText: "final",
      rounds: 3,
      finalRoundForced: true,
    });
    expect(fetch.execute).toHaveBeenCalledTimes(1);
    expect(requests[2]).toMatchObject({
      toolChoice: { type: "none" },
      toolOutputs: [{ callId: "2" }],
      messages: options.messages,
      continuationMessages: [
        { role: "user", content: "child results" },
        { role: "user", content: expect.stringMatching(/stop calling tools/i) },
      ],
    });
    expect(requests[2].continuation).toBe(continuation);
  });

  it("keeps an unusable reserved-round reply a forced success without promoting it", async () => {
    const markup = '<|tool_calls|><|invoke name="search_index">';
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [{ id: "1", name: "search_index", arguments: {} }],
        },
      ],
      [{ content: markup, isComplete: true }],
    ]);
    const classified: [number, string][] = [];

    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [{ role: "user", content: "q" }],
      tools: new ToolManager([tool("search_index").handler]),
      policy: policy([]),
      maxRounds: 2,
      finalAnswerRound: true,
      onRoundClassified: (round, classification) => void classified.push([round, classification]),
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: markup, finalRoundForced: true });
    expect(classified).toEqual([[2, "intermediate"]]);
  });

  it("marks a run its ending tool closed and does not promote leaked markup of an ordinary round", async () => {
    const run = async (answer: ChatResponseChunk) => {
      const classified: string[] = [];
      const result = await new ThinkingResearchRunner({
        modelRound: new ChatCompletionsRoundAdapter(new ScriptedProvider([[answer]])),
        model: "m",
        messages: [{ role: "user", content: "q" }],
        tools: new ToolManager([tool("ask").handler]),
        policy: policy([]),
        endingTool: "ask",
        onRoundClassified: (_round, classification) => void classified.push(classification),
      }).run();
      return { result, classified };
    };

    const ended = await run({
      content: "",
      isComplete: true,
      toolCalls: [{ id: "1", name: "ask", arguments: {} }],
    });
    const leaked = await run({
      content: "<tool_run_subagent>x</tool_run_subagent>",
      isComplete: true,
    });

    expect(ended.result).toMatchObject({ ok: true, answerText: "", endedByTool: true });
    expect(leaked.classified).toEqual(["intermediate"]);
    expect(leaked.result).not.toHaveProperty("endedByTool");
  });

  it("retries one cut round without tools beyond the round limit, but never a cut continuation", async () => {
    const text = (value: string, stopReason: "complete" | "length" = "complete") => ({
      items: [{ type: "text" as const, text: value }],
      stopReason,
    });
    const search: ModelRoundResult = {
      items: [{ type: "toolCall", call: { id: "1", name: "search_index", arguments: {} } }],
      stopReason: "tool_calls",
    };
    const continuation = (): ProviderContinuationState => ({
      provider: "openai-compatible",
      dispose: vi.fn(),
    });
    async function run(replies: ModelRoundResult[], requiredTools: string[] = []) {
      const requests: ModelRoundRequest[] = [];
      const classified: [number, string][] = [];
      const accepted = vi.fn();
      const result = await new ThinkingResearchRunner({
        modelRound: {
          listModels: async () => ["m"],
          runRound: async (request) => {
            requests.push({ ...request, messages: [...request.messages] });
            return replies[requests.length - 1]!;
          },
        },
        model: "m",
        messages: [{ role: "user", content: "q" }],
        tools: new ToolManager([tool("search_index").handler]),
        policy: policy(requiredTools),
        maxRounds: 2,
        finalAnswerRound: true,
        roundHooks: {
          beforeModelRound: async () => null,
          afterRoundAccepted: accepted,
          beforeFinalize: async () => "ready",
        },
        onRoundClassified: (round, classification) => void classified.push([round, classification]),
      }).run();
      return { result, requests, classified, accepted };
    }

    const stray = continuation();
    const atLimit = await run([
      search,
      { ...text("Cut ans", "length"), continuation: stray },
      text("Short."),
    ]);
    expect(atLimit.result).toMatchObject({
      ok: true,
      answerText: "Short.",
      finalRoundForced: true,
      rounds: 3,
      stopReasons: ["tool_calls", "length", "complete"],
    });
    expect(atLimit.requests[2]!.messages).toEqual([
      ...atLimit.requests[1]!.messages,
      cutRoundMessage(),
    ]);
    expect(atLimit.requests[2]!.continuation).toBeUndefined();
    expect(stray.dispose).toHaveBeenCalled();
    expect(atLimit.classified).toEqual([
      [2, "intermediate"],
      [3, "final"],
    ]);
    expect(atLimit.accepted).toHaveBeenCalledTimes(3);

    const early = await run([text("Cut ans", "length"), text("Short.")]);
    expect(early.result).toMatchObject({ ok: true, answerText: "Short.", rounds: 2 });
    expect(early.result).not.toHaveProperty("finalRoundForced");
    expect(early.requests[1]!.toolChoice).toEqual({ type: "none" });

    const failing: [string, ModelRoundResult[], string[], number][] = [
      ["second cut", [text("a", "length"), text("b", "length")], [], 2],
      ["blank retry", [text("a", "length"), text(" ")], [], 2],
      [
        "cut continuation",
        [{ ...search, continuation: continuation() }, text("a", "length")],
        [],
        2,
      ],
      ["required tool missing", [text("a", "length")], ["search_index"], 1],
    ];
    for (const [name, replies, requiredTools, requests] of failing) {
      const failed = await run(replies, requiredTools);
      expect(failed.result, name).toMatchObject({ ok: false, reason: "context-limit-exceeded" });
      expect(failed.requests, name).toHaveLength(requests);
      expect(
        failed.classified.filter(([, classification]) => classification === "final"),
        name,
      ).toEqual([]);
    }
  });

  it("delivers the synthesis nudge once on a continuation after the result budget runs out", async () => {
    const { options, requests } = progressingPageReads();

    const beforeFinalize = vi
      .fn()
      .mockResolvedValueOnce("resume-with-results")
      .mockResolvedValue("ready");

    const result = await new ThinkingResearchRunner({
      ...options,
      maxResultChars: 10,
      finalAnswerRound: true,
      roundHooks: {
        beforeModelRound: async () => null,
        afterRoundAccepted: () => {},
        beforeFinalize,
      },
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: "final", rounds: 3 });
    expect(requests[1]).toMatchObject({
      toolChoice: { type: "none" },
      continuationMessages: [
        { role: "user", content: expect.stringMatching(/stop calling tools/i) },
      ],
    });
    expect(requests[1].continuationMessages).toHaveLength(1);
    expect(requests[2].toolChoice).toEqual({ type: "none" });
    expect(requests[2].continuationMessages ?? []).toEqual([]);
  });

  it("tells the model once, two tool rounds before the reserved answer round, that its work ends", async () => {
    const notice = wrapUpNotice(WRAP_UP_ROUNDS_LEFT);
    const notices = (messages: ChatMessage[] = []) =>
      messages.filter((message) => message.content === notice).length;

    const continued = progressingPageReads();
    const result = await new ThinkingResearchRunner({
      ...continued.options,
      maxRounds: 12,
      finalAnswerRound: true,
    }).run();
    expect(result).toMatchObject({ ok: true, rounds: 12, finalRoundForced: true });
    expect(continued.requests.map((request) => notices(request.continuationMessages))).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0,
    ]);
    expect(continued.requests.map((request) => notices(request.messages))).not.toContain(1);
    expect(continued.requests[11].toolChoice).toEqual({ type: "none" });
    expect(result.promptRounds[9].messages).toContainEqual({ role: "user", chars: notice.length });

    const cut = progressingPageReads();
    const sent: ChatMessage[][] = [];
    const cutResult = await new ThinkingResearchRunner({
      ...cut.options,
      maxRounds: 12,
      finalAnswerRound: true,
      modelRound: {
        listModels: async () => ["m"],
        runRound: async (request) => {
          sent.push([...request.messages]);
          const { continuation: _continuation, ...reply } =
            await cut.options.modelRound.runRound(request);
          return sent.length === 10 ? { items: [], stopReason: "length" } : reply;
        },
      },
    }).run();
    expect(cutResult).toMatchObject({ ok: true, answerText: "final", rounds: 11 });
    expect(sent[9].slice(0, sent[8].length)).toEqual(sent[8]);
    expect(sent[9].at(-1)?.content).toBe(notice);
    expect(sent.map((messages) => notices(messages))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  });

  it("runs at most 3 run_subagent calls concurrently within one round", async () => {
    let active = 0;
    let maxActive = 0;
    const subAgent = tool(
      "run_subagent",
      vi.fn().mockImplementation(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await settle(10);
        active -= 1;
        return { ok: true, value: { answer: "done" } };
      }),
    );
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [
            { id: "1", name: "run_subagent", arguments: { task: "a" } },
            { id: "2", name: "run_subagent", arguments: { task: "b" } },
            { id: "3", name: "run_subagent", arguments: { task: "c" } },
            { id: "4", name: "run_subagent", arguments: { task: "d" } },
          ],
        },
      ],
      [{ content: "final", isComplete: true }],
    ]);
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([subAgent.handler]),
      policy: policy([]),
    }).run();

    expect(result).toMatchObject({ ok: true, answerText: "final" });
    expect(subAgent.execute).toHaveBeenCalledTimes(4);
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBeGreaterThan(1);
  });

  it("emits all parallel sub-agent starts before awaiting the first result", async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstCanFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const subAgent = tool(
      "run_subagent",
      vi.fn().mockImplementation(async (input: { task?: string }) => {
        events.push(`execute:${input.task}`);
        if (input.task === "a") {
          await firstCanFinish;
        }
        return { ok: true, value: { answer: input.task } };
      }),
    );
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [
            { id: "1", name: "run_subagent", arguments: { task: "a" } },
            { id: "2", name: "run_subagent", arguments: { task: "b" } },
          ],
        },
      ],
      [{ content: "final", isComplete: true }],
    ]);

    const resultPromise = new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([subAgent.handler]),
      policy: policy([]),
      onToolCall: (id) => {
        events.push(`start:${id}`);
      },
      onToolResult: (id) => {
        events.push(`result:${id}`);
      },
    }).run();
    await eventually(() => {
      expect(events.length).toBeGreaterThanOrEqual(4);
    });

    expect(events).toEqual(["start:1", "start:2", "execute:a", "execute:b"]);

    releaseFirst();
    const result = await resultPromise;
    expect(result).toMatchObject({ ok: true, answerText: "final" });
  });

  it("runs independent read tools in one round concurrently, keeping result order", async () => {
    let active = 0;
    let peak = 0;
    let started = 0;
    let releaseAll!: () => void;
    const allStarted = new Promise<void>((resolve) => (releaseAll = resolve));

    const search = tool(
      "search_index",
      vi.fn().mockImplementation(async (input: { q?: string }) => {
        active += 1;
        peak = Math.max(peak, active);
        started += 1;
        if (started === 3) releaseAll();
        await allStarted;
        active -= 1;
        return { ok: true, value: { results: [{ evidenceId: `e-${input.q}` }] } };
      }),
    );
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [
            { id: "1", name: "search_index", arguments: { q: "a" } },
            { id: "2", name: "search_index", arguments: { q: "b" } },
            { id: "3", name: "search_index", arguments: { q: "c" } },
          ],
        },
      ],
      [{ content: "final", isComplete: true }],
    ]);

    const results: string[] = [];
    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([search.handler]),
      policy: policy([]),
      onToolResult: (id) => results.push(id),
    }).run();

    expect(peak).toBe(3); // all three read calls overlapped
    expect(results).toEqual(["1", "2", "3"]); // results still surface in call order
    expect(result).toMatchObject({ ok: true, answerText: "final" });
  });

  it("runs mutation tools inline in call order, never overlapping", async () => {
    let active = 0;
    let peak = 0;

    let started = 0;
    let releaseAll!: () => void;
    const bothStarted = new Promise<void>((resolve) => (releaseAll = resolve));
    void settle(20).then(() => releaseAll());
    const update = tool(
      "update_note",
      vi.fn().mockImplementation(async () => {
        active += 1;
        peak = Math.max(peak, active);
        started += 1;
        if (started === 2) releaseAll();
        await bothStarted;
        active -= 1;
        return { ok: true, value: { ok: true } };
      }),
    );
    const provider = new ScriptedProvider([
      [
        {
          content: "",
          isComplete: true,
          toolCalls: [
            { id: "1", name: "update_note", arguments: { path: "a.md" } },
            { id: "2", name: "update_note", arguments: { path: "b.md" } },
          ],
        },
      ],
      [{ content: "final", isComplete: true }],
    ]);

    const result = await new ThinkingResearchRunner({
      modelRound: new ChatCompletionsRoundAdapter(provider),
      model: "m",
      messages: [],
      tools: new ToolManager([update.handler]),
      policy: policy([]),
    }).run();

    expect(peak).toBe(1); // mutations were not pre-launched — they ran one at a time
    expect(result).toMatchObject({ ok: true, answerText: "final" });
  });
});
