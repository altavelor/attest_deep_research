import type { ChatModelProvider, ChatRequest } from "@core/agent";
import { ModelPageExtractor } from "@adapters/research-tools";

function modelReplying(
  reply: string,
  requests: ChatRequest[] = [],
  stopReason?: "length" | "complete",
): ChatModelProvider {
  return {
    listModels: async () => [],
    streamChat: async function* (request) {
      requests.push(request);
      yield { content: reply.slice(0, 5), isComplete: false };
      yield {
        content: reply.slice(5),
        isComplete: true,
        ...(stopReason ? { events: [{ type: "complete" as const, stopReason }] } : {}),
      };
    },
  };
}

describe("ModelPageExtractor", () => {
  it("asks for the quotes on both sides of a question, one message a line", async () => {
    const requests: ChatRequest[] = [];
    const extractor = new ModelPageExtractor({
      chatModel: modelReplying('["a quote"]', requests),
      model: "m",
    });

    await extractor.extract({ task: "Before?\n\nNow\u0007 then?", kind: "question", text: "page" });

    expect(requests[0]!.messages[0]!.content).toContain(
      "help answer a question. Include those that disagree with, limit or qualify the likely answer.",
    );
    expect(requests[0]!.messages[1]!.content).toBe(
      "Question: Before?\nNow then?\n\nPage text:\n<page>\npage\n</page>",
    );
  });

  it("asks once with a low temperature and a full output cap even for a few quotes and keeps the strings of a fenced array and nothing from a reply that is not one", async () => {
    const requests: ChatRequest[] = [];
    const controller = new AbortController();
    const extractor = new ModelPageExtractor({
      chatModel: modelReplying('```json\n["first quote", 7, null, "second quote"]\n```', requests),
      model: "chat-model",
    });

    const result = await extractor.extract({
      task: "the\n rate\u0007",
      text: "page text",
      maxExtracts: 3,
      signal: controller.signal,
    });

    expect(result).toEqual({ passages: ["first quote", "second quote"] });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: "chat-model",
      temperature: 0.1,
      maxTokens: 4_000,
      reasoningEnabled: false,
      signal: controller.signal,
    });
    expect(requests[0]!.messages[0]!.content).toContain("up to 3 strings");
    expect(requests[0]!.messages[1]!.content).toBe(
      "Task: the rate\n\nPage text:\n<page>\npage text\n</page>",
    );
    const answer = (reply: string) =>
      new ModelPageExtractor({ chatModel: modelReplying(reply), model: "m" }).extract({
        task: "t",
        text: "x",
      });
    await expect(answer('Sure! ["a quote"]')).resolves.toEqual({ passages: [] });
    await expect(answer('{"quotes":["a quote"]}')).resolves.toEqual({ passages: [] });
    let chunksRead = 0;
    const endless: ChatModelProvider = {
      listModels: async () => [],
      streamChat: async function* () {
        for (;;) {
          chunksRead += 1;
          yield { content: " ".repeat(5_000), isComplete: false };
        }
      },
    };
    await new ModelPageExtractor({ chatModel: endless, model: "m" }).extract({
      task: "t",
      text: "x",
    });
    expect(chunksRead).toBe(4);
  });

  it("keeps the quotes that closed before a reply was cut at the output limit and reports the cut", async () => {
    const requests: ChatRequest[] = [];
    const extractor = new ModelPageExtractor({
      chatModel: modelReplying('["first quote","second qu', requests, "length"),
      model: "m",
    });
    const finished = new ModelPageExtractor({
      chatModel: modelReplying('["first quote"]', [], "complete"),
      model: "m",
    });

    await expect(extractor.extract({ task: "t", text: "x" })).resolves.toEqual({
      passages: ["first quote"],
      cut: true,
    });
    expect(requests[0]!.messages[0]!.content).toContain("up to 8 strings");
    await expect(finished.extract({ task: "t", text: "x" })).resolves.toStrictEqual({
      passages: ["first quote"],
    });
  });

  it("parses a reply with a very long run of spaces after the fence in linear time", async () => {
    const extractor = new ModelPageExtractor({
      chatModel: modelReplying(`\`\`\`json${" ".repeat(20_000)}x`),
      model: "m",
    });

    await expect(extractor.extract({ task: "t", text: "x" })).resolves.toEqual({ passages: [] });
  });
});
