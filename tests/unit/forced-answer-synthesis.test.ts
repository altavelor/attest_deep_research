import { synthesizeForcedAnswer } from "@application/use-cases/research/forcedAnswerSynthesis";
import type { ModelRoundRequest, ModelRoundResult } from "@core/agent";

type Reply = (request: ModelRoundRequest) => ModelRoundResult;

function provider(reply: Reply) {
  const requests: ModelRoundRequest[] = [];
  return {
    requests,
    modelRound: {
      listModels: async () => ["m"],
      runRound: async (request: ModelRoundRequest) => {
        requests.push(request);
        return reply(request);
      },
    },
  };
}

function text(value: string, stopReason: ModelRoundResult["stopReason"]): Reply {
  return () => ({ items: [{ type: "text", text: value }], stopReason });
}

describe("synthesizeForcedAnswer", () => {
  it("sends one tool-less request and keeps only usable text", async () => {
    const usage = { inputTokens: 7, outputTokens: 3, reasoningTokens: 0, cachedInputTokens: 0 };
    const cases: [Reply, object][] = [
      [
        () => ({ items: [{ type: "text", text: "Answer." }], stopReason: "complete", usage }),
        { text: "Answer.", stopReason: "complete", usage },
      ],
      [text("Cut answ", "length"), { text: "Cut answ", stopReason: "length" }],
      [
        (request) => {
          request.onDelta?.({ type: "text", text: "Streamed." });
          return text("Streamed.", "complete")(request);
        },
        { text: "Streamed." },
      ],
      [text('<|tool_calls|><|invoke name="search_web">', "complete"), { text: "" }],
      [text("Broken", "error"), { text: "", stopReason: "error" }],
      [
        () => {
          throw new Error("host refused");
        },
        { text: "", stopReason: "failed", error: "host refused" },
      ],
    ];
    const messages = [{ role: "user" as const, content: "Question" }];

    for (const [reply, expected] of cases) {
      const { modelRound, requests } = provider(reply);
      const deltas: unknown[] = [];

      const answer = await synthesizeForcedAnswer({
        modelRound,
        model: "m",
        messages,
        maxTokens: 50,
        onDelta: (delta) => deltas.push(delta),
      });

      expect(answer).toMatchObject(expected);
      expect(deltas).toEqual(answer.text ? [{ type: "text", text: answer.text }] : []);
      expect(requests).toEqual([
        expect.objectContaining({
          model: "m",
          messages,
          tools: [],
          toolChoice: { type: "none" },
          maxTokens: 50,
        }),
      ]);
    }

    const controller = new AbortController();
    const aborting = provider(() => {
      controller.abort();
      throw new Error("stopped");
    });
    await expect(
      synthesizeForcedAnswer({
        modelRound: aborting.modelRound,
        model: "m",
        messages,
        signal: controller.signal,
      }),
    ).rejects.toThrow("stopped");
  });
});
