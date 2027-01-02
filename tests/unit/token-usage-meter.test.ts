import { vi } from "vitest";
import type { RunMetrics } from "@application/contracts/research";
import { TokenUsageMeter } from "@application/use-cases/research/TokenUsageMeter";
import { attachRunUsage } from "@application/use-cases/research/runDiagnostics";
import { attentionItems } from "@apps/obsidian/ui/diagnostics/report/attention";
import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import { minimalDiagnostics } from "../support/diagnosticReport";
import type { ChatResponseChunk, ModelRoundProvider, ModelRoundResult } from "@core/agent";
import { collectAsync } from "../support/async";

type StopReason = ModelRoundResult["stopReason"];

const FIXED = new Date("2026-01-01T00:00:00.000Z");
const USAGE = { inputTokens: 3, outputTokens: 1, reasoningTokens: 0, cachedInputTokens: 0 };

function steppedClock(): { now: () => Date; at: (seconds: number) => void } {
  let seconds = 0;
  return {
    now: () => new Date(FIXED.getTime() + seconds * 1000),
    at: (value) => {
      seconds = value;
    },
  };
}

function iso(seconds: number): string {
  return new Date(FIXED.getTime() + seconds * 1000).toISOString();
}

function stream(...stops: StopReason[]): ChatResponseChunk[] {
  return [
    {
      content: "x",
      isComplete: false,
      events: [
        { type: "usage", ...USAGE },
        { type: "usage", ...USAGE },
      ],
    },
    {
      content: "",
      isComplete: true,
      events: stops.map((stopReason) => ({ type: "complete" as const, stopReason })),
    },
  ];
}

function chatModelOf(...streams: Array<ChatResponseChunk[] | Error>) {
  const calls = [...streams];
  return {
    listModels: async () => [],
    async *streamChat() {
      const next = calls.shift()!;
      if (next instanceof Error) throw next;
      yield* next;
    },
  };
}

function roundsOf(...results: Array<Partial<ModelRoundResult> | Error>) {
  const calls = [...results];
  return {
    listModels: async () => [],
    runRound: async (): Promise<ModelRoundResult> => {
      const next = calls.shift()!;
      if (next instanceof Error) throw next;
      return { items: [], stopReason: "complete", ...next };
    },
  };
}

describe("token usage meter", () => {
  it("reports the current parent context without adding child usage or earlier requests", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    meter.trackMainContext(true);
    const samples: RunMetrics[] = [];
    meter.observe((metrics) => samples.push(metrics));
    const parent = meter.agentRoundProvider(
      roundsOf(
        { usage: { ...USAGE, inputTokens: 100, outputTokens: 20 } },
        { usage: { ...USAGE, inputTokens: 250, outputTokens: 30 } },
      ),
    );
    const child = meter.agentRoundProvider(
      roundsOf({ usage: { ...USAGE, inputTokens: 900, outputTokens: 80 } }),
      "child",
    );
    const request = { model: "m", messages: [{ role: "user" as const, content: "Question" }] };
    await parent.runRound(request);
    expect(meter.metrics().mainContextTokens).toBe(120);
    await child.runRound(request);
    expect(meter.metrics().mainContextTokens).toBe(120);
    await parent.runRound(request);
    expect(meter.metrics().mainContextTokens).toBe(280);
    expect(samples.some((sample) => sample.mainContextTokens === 280)).toBe(true);
    meter.reset();
    expect(meter.metrics().mainContextTokens).toBeUndefined();
  });

  it("estimates a growing parent context when a provider omits token usage", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    meter.trackMainContext(true);
    const snapshots: RunMetrics[] = [];
    meter.observe((metrics) => snapshots.push(metrics));
    const provider = meter.agentRoundProvider({
      listModels: async () => [],
      async runRound(request) {
        request.onDelta?.({ type: "text", text: "abcd".repeat(10) });
        return { items: [], stopReason: "complete" };
      },
    });
    const messages = [{ role: "user" as const, content: "Question" }];
    await provider.runRound({ model: "m", messages });
    const first = meter.metrics().mainContextTokens!;
    await provider.runRound({
      model: "m",
      messages: [...messages, { role: "tool", content: "evidence ".repeat(100) }],
    });
    expect(meter.metrics().mainContextTokens!).toBeGreaterThan(first);
    expect(snapshots.some((sample) => sample.mainContextTokens === first)).toBe(true);
  });
  it("adds the usage of model rounds per stage and ignores counts that are not token counts", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const usages = [
      { inputTokens: 30, outputTokens: 5, reasoningTokens: 0, cachedInputTokens: 0 },
      { inputTokens: -1, outputTokens: 2.5, reasoningTokens: 0, cachedInputTokens: 0 },
      undefined,
    ];
    const rounds = meter.roundProvider({
      listModels: async () => [],
      runRound: async () => ({ items: [], stopReason: "complete", usage: usages.shift() }),
    });
    expect(meter.total()).toBeNull();
    for (let call = 0; call < 3; call += 1) await rounds.runRound({ model: "m", messages: [] });
    expect(meter.total()).toEqual({ inputTokens: 30, outputTokens: 5 });
    meter.add({ inputTokens: 1 });
    expect(meter.total()).toEqual({ inputTokens: 31, outputTokens: 5 });
    meter.enter("writing");
    meter.add({ outputTokens: 7 });
    const times = { startedAt: FIXED.toISOString(), endedAt: FIXED.toISOString() };
    expect(meter.byStage()).toEqual([
      {
        stage: "gathering",
        inputTokens: 31,
        outputTokens: 5,
        requests: 3,
        limitedRequests: 0,
        ...times,
      },
      {
        stage: "writing",
        inputTokens: 0,
        outputTokens: 7,
        requests: 0,
        limitedRequests: 0,
        ...times,
      },
    ]);
    meter.reset();
    expect(meter.byStage()).toEqual([]);
  });

  it("reports cumulative metrics to the observer", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const snapshots: RunMetrics[] = [];
    meter.observe((metrics) => {
      snapshots.push(metrics);
      throw new Error("Observer failed");
    });
    const chat = meter.chatModel(
      chatModelOf(
        ...[
          { inputTokens: 100, cachedInputTokens: 40 },
          { inputTokens: 50, cachedInputTokens: 20 },
        ].map(
          (usage) =>
            [
              { content: "x", isComplete: true, events: [{ type: "usage", ...USAGE, ...usage }] },
            ] satisfies ChatResponseChunk[],
        ),
      ),
    );
    const request = { model: "m", messages: [] };
    await collectAsync(chat.streamChat(request));
    await collectAsync(chat.streamChat(request));
    meter.add({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 3 });
    expect(snapshots).toEqual([
      { inputTokens: 100, outputTokens: 1, cachedInputTokens: 40, requests: 0 },
      { inputTokens: 100, outputTokens: 1, cachedInputTokens: 40, requests: 1 },
      { inputTokens: 150, outputTokens: 2, cachedInputTokens: 60, requests: 1 },
      { inputTokens: 150, outputTokens: 2, cachedInputTokens: 60, requests: 2 },
    ]);
    expect(meter.total()).toEqual({ inputTokens: 150, outputTokens: 2 });

    meter.observe(undefined);
    const rounds = meter.roundProvider(
      roundsOf({ usage: { ...USAGE, inputTokens: 2, cachedInputTokens: 10 } }),
    );
    await rounds.runRound(request);
    meter.add({ inputTokens: 1, cachedInputTokens: 0.5 });
    expect(meter.metrics()).toEqual({
      inputTokens: 153,
      outputTokens: 3,
      cachedInputTokens: 62,
      requests: 3,
    });
    expect(snapshots).toHaveLength(4);
    meter.reset();
    expect(meter.metrics()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      requests: 0,
    });
  });

  it("observes interleaved model deltas independently of final usage", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const snapshots: RunMetrics[] = [];
    meter.observe((metrics) => snapshots.push(metrics));
    const onDelta = vi.fn();
    const provider: ModelRoundProvider = {
      listModels: async () => [],
      async runRound(request) {
        request.onDelta?.({ type: "reasoningSummary", text: "thinking" });
        await Promise.resolve();
        request.onDelta?.({ type: "text", text: "answer" });
        request.onDelta?.({ type: "reasoningSummary", text: "terminal summary", terminal: true });
        return { items: [], stopReason: "complete", usage: { ...USAGE, outputTokens: 500 } };
      },
    };
    const first = meter.agentRoundProvider(provider, "alpha");
    const second = meter.agentRoundProvider(provider);
    const text = "stream";
    const chat = meter.chatModel(
      chatModelOf([
        { content: text, isComplete: false, events: [{ type: "text-delta", text }] },
        { content: "legacy", isComplete: false },
        { content: "", isComplete: true, events: [{ type: "usage", ...USAGE }] },
      ]),
    );

    const request = { model: "m", messages: [] };
    await Promise.all([
      first.runRound({ ...request, onDelta }),
      second.runRound(request),
      collectAsync(chat.streamChat(request)),
    ]);

    expect(onDelta).toHaveBeenCalledTimes(3);
    expect(
      snapshots.some((sample) => sample.outputTokens === 0 && sample.streamedOutputChars === 8),
    ).toBe(true);
    await meter.agentRoundProvider(provider, "alpha").runRound(request);
    expect(meter.metrics()).toMatchObject({
      outputTokens: 1501,
      streamedOutputChars: 54,
      streamedOutputCharsBySession: { main: 12, "agent:alpha": 28, "branch:1": 14 },
      requests: 4,
    });
    meter.reset();
    expect(meter.metrics().streamedOutputCharsBySession).toBeUndefined();
  });

  it("bounds cumulative run metrics when valid reports exceed the safe integer range", () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const limit = Number.MAX_SAFE_INTEGER;
    const start = limit - 1;
    meter.noteRequest(true);
    meter.add({ inputTokens: start, outputTokens: start, cachedInputTokens: start });
    expect(meter.metrics()).toEqual({
      inputTokens: start,
      outputTokens: start,
      cachedInputTokens: start,
      requests: 1,
    });

    meter.add({ inputTokens: 4, outputTokens: 4, cachedInputTokens: 4 });
    expect(meter.metrics()).toEqual({
      inputTokens: limit,
      outputTokens: limit,
      cachedInputTokens: limit,
      requests: 1,
    });
    const legacyUsage = { inputTokens: start + 4, outputTokens: start + 4 };
    const legacyRequests = { requests: 1, limitedRequests: 1 };
    expect(meter.total()).toEqual(legacyUsage);
    expect(meter.requestTotals()).toEqual(legacyRequests);
    expect(meter.byStage()[0]).toMatchObject({ ...legacyUsage, ...legacyRequests });
  });

  it("counts one request per stream, limited only when a complete event stopped at the length limit", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const chat = meter.chatModel(
      chatModelOf(
        stream("length"),
        stream("error"),
        stream("tool_calls"),
        stream("complete", "length"),
        stream("length", "complete"),
      ),
    );
    for (let call = 0; call < 5; call += 1) {
      await collectAsync(chat.streamChat({ model: "m", messages: [] }));
    }
    meter.add({ inputTokens: 1 });
    expect(meter.requestTotals()).toEqual({ requests: 5, limitedRequests: 3 });
    expect(meter.byStage()[0]).toMatchObject({ requests: 5, limitedRequests: 3 });
    meter.reset();
    expect(meter.requestTotals()).toEqual({ requests: 0, limitedRequests: 0 });
  });

  it("counts the requests of the extraction role apart, inside the totals, and adds no fields to a stage without them", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const answers = meter.chatModel(chatModelOf(stream("length")));
    await collectAsync(answers.streamChat({ model: "m", messages: [] }));
    meter.add({ inputTokens: 1 });
    expect(Object.keys(meter.byStage()[0])).not.toContain("extractionRequests");

    const extraction = meter.chatModel(
      chatModelOf(stream("length"), stream("complete")),
      "extraction",
    );
    for (let call = 0; call < 2; call += 1) {
      await collectAsync(extraction.streamChat({ model: "m", messages: [] }));
    }

    expect(meter.requestTotals()).toEqual({ requests: 3, limitedRequests: 2 });
    expect(meter.byStage()[0]).toMatchObject({
      requests: 3,
      limitedRequests: 2,
      extractionRequests: 2,
      limitedExtractionRequests: 1,
    });
  });

  it("counts a round as limited when it stopped at the length limit, with or without usage", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const rounds = meter.roundProvider(
      roundsOf({ stopReason: "length", usage: USAGE }, { stopReason: "error" }, {}),
    );
    for (let call = 0; call < 3; call += 1) await rounds.runRound({ model: "m", messages: [] });
    expect(meter.requestTotals()).toEqual({ requests: 3, limitedRequests: 1 });
    expect(meter.byStage()[0]).toMatchObject({ requests: 3, limitedRequests: 1 });
  });

  it("keeps the request counts of a run whose providers reported no tokens and raises the output-limit item from them", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const rounds = meter.roundProvider(roundsOf({ stopReason: "length" }));
    await rounds.runRound({ model: "m", messages: [] });
    const untouched = minimalDiagnostics();

    const attached = attachRunUsage(untouched, meter);

    expect(attached.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      requests: 1,
      limitedRequests: 1,
    });
    expect(attachRunUsage(untouched, new TokenUsageMeter(() => FIXED))).toBe(untouched);
    expect(
      attentionItems(buildRunFlow(attached)).map((item) => [item.code, item.detail]),
    ).toContainEqual(["output-limited", "1 of 1 requests."]);
  });

  it("counts a call that fails or is abandoned as a request and keeps the failure", async () => {
    const meter = new TokenUsageMeter(() => FIXED);
    const chat = meter.chatModel(chatModelOf(new Error("stream failed"), stream("complete")));
    await expect(collectAsync(chat.streamChat({ model: "m", messages: [] }))).rejects.toThrow(
      "stream failed",
    );
    for await (const _chunk of chat.streamChat({ model: "m", messages: [] })) break;
    const rounds = meter.roundProvider(roundsOf(new Error("round failed")));
    await expect(rounds.runRound({ model: "m", messages: [] })).rejects.toThrow("round failed");
    expect(meter.requestTotals()).toEqual({ requests: 3, limitedRequests: 0 });
  });

  it("chains stage times through the clock, keeping the first start of a re-entered stage", () => {
    const clock = steppedClock();
    const meter = new TokenUsageMeter(clock.now);
    meter.add({ inputTokens: 1 });
    clock.at(10);
    meter.enter("writing");
    meter.add({ inputTokens: 1 });
    clock.at(20);
    meter.enter("quiet");
    clock.at(30);
    meter.enter("gathering");
    meter.add({ inputTokens: 1 });
    clock.at(40);
    meter.enter("writing");
    clock.at(50);

    expect(
      meter.byStage().map(({ stage, startedAt, endedAt }) => [stage, startedAt, endedAt]),
    ).toEqual([
      ["gathering", iso(0), iso(40)],
      ["writing", iso(10), iso(50)],
    ]);
  });

  it("lists at most twelve stages", () => {
    const meter = new TokenUsageMeter(() => FIXED);
    for (let stage = 0; stage < 13; stage += 1) {
      meter.enter(`stage-${stage}`);
      meter.add({ inputTokens: 1 });
    }
    const stages = meter.byStage().map((entry) => entry.stage);
    expect(stages).toHaveLength(12);
    expect(stages.at(-1)).toBe("stage-11");
  });
});
