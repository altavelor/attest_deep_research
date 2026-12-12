import {
  forcedAnswerEvidenceMessage,
  synthesizeBoundedAnswer,
  synthesizeForcedAnswer,
} from "@application/use-cases/research/forcedAnswerSynthesis";
import { FORCED_ANSWER_EVIDENCE_CHARS } from "@application/use-cases/research/sub-agent/forcedAnswerExcerpts";
import type { ModelRoundRequest, ModelRoundResult } from "@core/agent";
import { ANSWER_VOICE_RULES } from "@core/research";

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
      [text("```xml\n<function_calls></function_calls>\n```", "complete"), { text: "" }],
      [
        text(`${"Long answer. ".repeat(20)}\n<function_calls></function_calls>`, "complete"),
        { text: "Long answer. ".repeat(20).trimEnd() },
      ],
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

describe("forcedAnswerEvidenceMessage", () => {
  it("holds the answer written from evidence to the chat answer voice", () => {
    expect(forcedAnswerEvidenceMessage(["[e1] Fact."]).content).toContain(ANSWER_VOICE_RULES);
  });
});

describe("synthesizeBoundedAnswer", () => {
  it("retries a cut answer on half the evidence and keeps a whole retry, else the longer text", async () => {
    const full = FORCED_ANSWER_EVIDENCE_CHARS;
    const refused: Reply = () => {
      throw new Error("host refused");
    };
    const cases: [Reply[], object, number[]][] = [
      [[text("Whole.", "complete")], { text: "Whole." }, [full]],
      [
        [text("A long cut text", "length"), text("Ok.", "complete")],
        { text: "Ok.", stopReason: "complete" },
        [full, full / 2],
      ],
      [
        [text("A long cut text", "length"), text("Short", "length")],
        { text: "A long cut text", stopReason: "length" },
        [full, full / 2],
      ],
      [
        [text("Cut", "length"), text("A longer cut", "length")],
        { text: "A longer cut", stopReason: "length" },
        [full, full / 2],
      ],
      [[text("Cut", "length"), text("", "complete")], { text: "Cut" }, [full, full / 2]],
      [[text("Cut", "length"), refused], { text: "Cut", stopReason: "length" }, [full, full / 2]],
    ];

    for (const [replies, expected, budgets] of cases) {
      const { modelRound, requests } = provider((request) =>
        replies[requests.length - 1]!(request),
      );
      const built: number[] = [];

      const answer = await synthesizeBoundedAnswer((evidenceChars) => {
        built.push(evidenceChars);
        return { modelRound, model: "m", messages: [] };
      });

      expect(answer).toMatchObject(expected);
      expect(built).toEqual(budgets);
    }

    const controller = new AbortController();
    const stopped = provider((request) => {
      controller.abort();
      return text("Cut", "length")(request);
    });
    await expect(
      synthesizeBoundedAnswer(() => ({
        modelRound: stopped.modelRound,
        model: "m",
        messages: [],
        signal: controller.signal,
      })),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(stopped.requests).toHaveLength(1);
  });
});
