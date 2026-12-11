import type { ChatModelProvider, ChatRequest } from "@core/agent";
import { ModelPageExtractor } from "@adapters/research-tools";

function modelReplying(reply: string, requests: ChatRequest[] = []): ChatModelProvider {
  return {
    listModels: async () => [],
    streamChat: async function* (request) {
      requests.push(request);
      yield { content: reply.slice(0, 5), isComplete: false };
      yield { content: reply.slice(5), isComplete: true };
    },
  };
}

describe("ModelPageExtractor", () => {
  it("asks once with a low temperature and a small output cap and keeps the strings of a fenced array and nothing from a reply that is not one", async () => {
    const requests: ChatRequest[] = [];
    const controller = new AbortController();
    const extractor = new ModelPageExtractor({
      chatModel: modelReplying('```json\n["first quote", 7, null, "second quote"]\n```', requests),
      model: "chat-model",
    });

    const result = await extractor.extract({
      task: "the\n rate\u0007",
      text: "page text",
      signal: controller.signal,
    });

    expect(result).toEqual({ passages: ["first quote", "second quote"] });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: "chat-model",
      temperature: 0.1,
      maxTokens: 1_500,
      reasoningEnabled: false,
      signal: controller.signal,
    });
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

  it("parses a reply with a very long run of spaces after the fence in linear time", async () => {
    const extractor = new ModelPageExtractor({
      chatModel: modelReplying(`\`\`\`json${" ".repeat(20_000)}x`),
      model: "m",
    });

    await expect(extractor.extract({ task: "t", text: "x" })).resolves.toEqual({ passages: [] });
  });
});
