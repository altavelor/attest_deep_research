import { ThinkingResearchRunner } from "@application/use-cases/research/ThinkingResearchRunner";
import { ToolManager } from "@application/tools/ToolManager";
import type { ChatMessage, ModelRoundProvider, ModelRoundRequest, Tool } from "@core/agent";
import type { ResearchExecutionPolicy } from "@core/research";

const POLICY: ResearchExecutionPolicy = {
  strategy: "thinking",
  reason: "thinking-eligible",
  requiredTools: [],
  bootstrapChoice: { type: "auto" },
  parallelToolCalls: false,
  supportsSpecificChoice: true,
};

function searchTool(): Tool<Record<string, unknown>, unknown> {
  return {
    definition: {
      type: "function",
      function: {
        name: "search_web",
        description: "search",
        parameters: { type: "object", properties: {} },
      },
    },
    parseInput: (value) => ({ ok: true, value }),
    execute: async (input) => ({
      ok: true,
      value: {
        results: [
          {
            resultId: `res-${String(input.query)}`,
            evidenceId: `ev-${String(input.query)}`,
            url: `https://example.com/${String(input.query)}`,
            title: `Title ${String(input.query)}`,
            snippet: "snippet-text ".repeat(850),
          },
        ],
      },
    }),
  };
}

describe("ThinkingResearchRunner context aging", () => {
  it("ages old search results in one batch, keeps the prefix stable and leaves the result budget alone", async () => {
    const snapshots: ChatMessage[][] = [];
    const modelRound: ModelRoundProvider = {
      listModels: async () => ["m"],
      async runRound(request: ModelRoundRequest) {
        snapshots.push(JSON.parse(JSON.stringify(request.messages)) as ChatMessage[]);
        const round = snapshots.length;
        if (round > 8) return { items: [{ type: "text", text: "final" }], stopReason: "complete" };
        return {
          items: [
            {
              type: "toolCall",
              call: { id: `c${round}`, name: "search_web", arguments: { query: `q${round}` } },
            },
          ],
          stopReason: "tool_calls",
        };
      },
    };

    const result = await new ThinkingResearchRunner({
      modelRound,
      model: "m",
      messages: [{ role: "user", content: "question" }],
      tools: new ToolManager([searchTool()]),
      policy: POLICY,
      maxResultChars: 200_000,
    }).run();

    const agedIds = (messages: ChatMessage[]) =>
      messages
        .filter((m) => m.role === "tool" && m.content.includes('"aged":true'))
        .map((m) => m.toolCallId);
    expect(snapshots.slice(0, 6).map(agedIds)).toEqual([[], [], [], [], [], []]);
    expect(snapshots.slice(6).map(agedIds)).toEqual(Array(3).fill(["c1", "c2", "c3"]));
    const aged = snapshots[6].find((m) => m.toolCallId === "c1")!;
    expect(JSON.parse(aged.content)).toMatchObject({
      aged: true,
      results: [{ resultId: "res-q1", url: "https://example.com/q1", title: "Title q1" }],
    });
    expect(snapshots[7].slice(0, snapshots[6].length)).toEqual(snapshots[6]);
    const fullLength = snapshots[5].find((m) => m.toolCallId === "c1")!.content.length;
    expect(result).toMatchObject({
      ok: true,
      answerText: "final",
      totalResultChars: 8 * fullLength,
      contextAging: { passes: 1, results: 3 },
    });
    expect(result.contextAging!.savedChars).toBeGreaterThan(3 * (fullLength - 600));
  });
});
