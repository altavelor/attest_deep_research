import type { ThinkingResearchResult } from "@application/use-cases/research/ThinkingResearchRunner";
import {
  answerFromCleanContext,
  needsCleanAnswer,
} from "@application/use-cases/research/strategies/thinkingCleanAnswer";
import { MAX_DELIVERY_ANSWER_CHARS } from "@application/research/subAgentResults";
import type { ModelRoundRequest } from "@core/agent";
import { MAX_PAGE_EVIDENCE_CHARS } from "@core/web";
import { markdownSource, retrieved } from "../support/factories";

const STATS = {
  diagnostics: [],
  satisfiedTools: [],
  repairedTools: [],
  rounds: 2,
  totalCalls: 1,
  duplicateCalls: 0,
  phases: [],
  promptRounds: [],
  stopReasons: [],
  maxResultChars: 100_000,
  totalResultChars: 0,
  reasoningItemCount: 0,
  reasoningSegments: [],
  continuationRounds: 0,
  deliveredResults: [],
  usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0 },
};

function failed(
  reason: Extract<ThinkingResearchResult, { ok: false }>["reason"],
): ThinkingResearchResult {
  return { ...STATS, ok: false, reason };
}

describe("needsCleanAnswer", () => {
  it("accepts only an unusable answer and failures a new context can recover", () => {
    const empty: ThinkingResearchResult = { ...STATS, ok: true, answerText: "" };
    const cases: [string, ThinkingResearchResult, boolean][] = [
      ["empty success of a turn-ending tool", { ...empty, endedByTool: true }, false],
      ["empty success", empty, true],
      ["answer", { ...empty, answerText: "A." }, false],
      ["tool tags", { ...empty, answerText: "<tool_run_subagent>x</tool_run_subagent>" }, true],
      ["markup quoted in code", { ...empty, answerText: "Use `<tool_call>` here." }, false],
      ["context limit", failed("context-limit-exceeded"), true],
      ["context limit before any round", { ...failed("context-limit-exceeded"), rounds: 0 }, false],
      ["loop", failed("loop-detected"), false],
      ["result budget", failed("tool-result-budget-exceeded"), false],
    ];

    for (const [name, result, expected] of cases) {
      expect(needsCleanAnswer(result, []), name).toBe(expected);
    }
  });
});

describe("answerFromCleanContext", () => {
  async function cleanRequests(
    deliveredResults: string[],
    stopReason: "complete" | "length" = "complete",
  ): Promise<ModelRoundRequest[]> {
    const requests: ModelRoundRequest[] = [];
    const pages = ["a", "b", "c", "d"].map((id) =>
      retrieved(id, markdownSource(`${id}.md`), "p".repeat(MAX_PAGE_EVIDENCE_CHARS)),
    );
    await answerFromCleanContext({
      result: { ...failed("provider-error"), deliveredResults },
      requiredTools: [],
      messages: [],
      evidence: { snapshot: () => ({ evidence: pages, citations: [], provenance: [] }) },
      explicitEvidence: [],
      registryEvidence: [],
      modelRound: {
        listModels: async () => ["m"],
        runRound: async (request) => {
          requests.push(request);
          return { items: [{ type: "text", text: "Answer." }], stopReason };
        },
      },
      model: "m",
      onDelta: () => undefined,
      onRoundClassified: () => undefined,
    });
    return requests;
  }

  async function cleanRequest(deliveredResults: string[]): Promise<ModelRoundRequest> {
    return (await cleanRequests(deliveredResults))[0]!;
  }

  function excerptLengths(request: ModelRoundRequest): number[] {
    const runs = request.messages.at(-1)!.content.match(/p{3,}/g) ?? [];
    return runs.map((run) => run.length);
  }

  it("bounds the child results and gives the excerpts what they leave of the result budget", async () => {
    const newest = "n".repeat(40_000);
    const repeated = "r".repeat(5_000);
    const filling = "f".repeat(MAX_DELIVERY_ANSWER_CHARS - newest.length - repeated.length);

    const request = await cleanRequest(["over", filling, repeated, repeated, newest]);

    const contents = request.messages.map((message) => message.content);
    expect(contents.slice(0, -1)).toEqual([filling, repeated, newest]);
    expect(excerptLengths(request)).toEqual([7_500, 7_500, 7_500, 7_500]);
    expect(excerptLengths(await cleanRequest([]))).toEqual([12_500, 12_500, 12_500, 12_500]);
    const oversized = await cleanRequest(["o".repeat(MAX_DELIVERY_ANSWER_CHARS + 1)]);
    expect(oversized.messages[0].content).toHaveLength(MAX_DELIVERY_ANSWER_CHARS);
    const [, retry] = await cleanRequests(["over", filling, repeated, repeated, newest], "length");
    expect(excerptLengths(retry!)).toEqual([2_500, 2_500, 2_500, 2_500]);
  });
});

describe("answerFromCleanContext with leaked markup", () => {
  it("rewrites an ordinary final round, and says no answer was written when nothing was gathered", async () => {
    const markup = "<tool_run_subagent>Find the weather</tool_run_subagent>";
    const answered = async (pages: ReturnType<typeof retrieved>[]) => {
      const result = await answerFromCleanContext({
        result: { ...STATS, ok: true, answerText: markup },
        requiredTools: [],
        messages: [],
        evidence: { snapshot: () => ({ evidence: pages, citations: [], provenance: [] }) },
        explicitEvidence: [],
        registryEvidence: [],
        modelRound: {
          listModels: async () => ["m"],
          runRound: async () => ({
            items: [{ type: "text", text: "Sunny." }],
            stopReason: "complete",
          }),
        },
        model: "m",
        translate: (key) => `translated ${key}`,
        onDelta: () => undefined,
        onRoundClassified: () => undefined,
      });
      return result.ok ? result.answerText : result.reason;
    };

    expect(await answered([retrieved("a", markdownSource("a.md"), "Weather.")])).toBe("Sunny.");
    expect(await answered([])).toBe("translated chat.answer.empty");
  });

  it("keeps the notice when the recovery fails and cuts markup from an answer that needs none", async () => {
    const markup = "<tool_run_subagent>Find the weather</tool_run_subagent>";
    const answered = async (answerText: string, failure: "empty" | "round" | "hooks") => {
      const result = await answerFromCleanContext({
        result: { ...STATS, ok: true, answerText },
        requiredTools: [],
        messages: [],
        evidence: {
          snapshot: () => ({
            evidence: [retrieved("a", markdownSource("a.md"), "Weather.")],
            citations: [],
            provenance: [],
          }),
        },
        explicitEvidence: [],
        registryEvidence: [],
        ...(failure === "hooks"
          ? {
              roundHooks: {
                beforeModelRound: async () => {
                  throw new Error("host gone");
                },
                afterRoundAccepted: () => undefined,
                beforeFinalize: async () => "ready" as const,
              },
            }
          : {}),
        modelRound: {
          listModels: async () => ["m"],
          runRound: async () => {
            if (failure === "round") throw new Error("refused");
            return { items: [], stopReason: "complete" };
          },
        },
        model: "m",
        onDelta: () => undefined,
        onRoundClassified: () => undefined,
      });
      return result.ok ? result.answerText : result.reason;
    };

    for (const failure of ["empty", "round", "hooks"] as const) {
      expect(await answered(markup, failure), failure).toBe(
        "The model did not write an answer. Ask again or choose another model.",
      );
    }
    const long = "Long answer. ".repeat(20);
    expect(await answered(`${long}\n${markup}`, "round")).toBe(long.trimEnd());
  });
});
