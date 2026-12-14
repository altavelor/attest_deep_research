import { ThinkingResearchRunner } from "@application/use-cases/research/ThinkingResearchRunner";
import { ThinkingContextAging } from "@application/use-cases/research/ThinkingContextAging";
import { ToolManager } from "@application/tools/ToolManager";
import type {
  ChatMessage,
  ModelRoundProvider,
  ModelRoundRequest,
  ProviderContinuationState,
  Tool,
} from "@core/agent";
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

function agedIds(messages: ChatMessage[]): Array<string | undefined> {
  return messages
    .filter((m) => m.role === "tool" && m.content.includes('"aged":true'))
    .map((m) => m.toolCallId);
}

async function runSearchRounds(options: {
  toolRounds: number;
  maxResultChars: number;
  continuationFromRound?: number;
  tools?: Tool[];
}) {
  const snapshots: ChatMessage[][] = [];
  const continuation: ProviderContinuationState = {
    provider: "openai-compatible",
    dispose: vi.fn(),
  };
  const modelRound: ModelRoundProvider = {
    listModels: async () => ["m"],
    async runRound(request: ModelRoundRequest) {
      snapshots.push(JSON.parse(JSON.stringify(request.messages)) as ChatMessage[]);
      const round = snapshots.length;
      if (round > options.toolRounds) {
        return { items: [{ type: "text", text: "final" }], stopReason: "complete" };
      }
      return {
        items: [
          {
            type: "toolCall",
            call: { id: `c${round}`, name: "search_web", arguments: { query: `q${round}` } },
          },
        ],
        stopReason: "tool_calls",
        ...(options.continuationFromRound !== undefined && round >= options.continuationFromRound
          ? { continuation }
          : {}),
      };
    },
  };
  const result = await new ThinkingResearchRunner({
    modelRound,
    model: "m",
    messages: [{ role: "user", content: "question" }],
    tools: new ToolManager([searchTool(), ...(options.tools ?? [])]),
    policy: POLICY,
    maxResultChars: options.maxResultChars,
  }).run();
  return { result, snapshots };
}

describe("ThinkingResearchRunner context aging", () => {
  it("ages old search results in one batch, keeps the prefix stable and leaves the result budget alone", async () => {
    const { result, snapshots } = await runSearchRounds({
      toolRounds: 8,
      maxResultChars: 200_000,
      tools: [
        {
          ...searchTool(),
          definition: {
            type: "function",
            function: { name: "search_index", description: "i", parameters: { type: "object" } },
          },
          pageScope: "pages",
        },
      ],
    });

    expect(snapshots.slice(0, 6).map(agedIds)).toEqual([[], [], [], [], [], []]);
    expect(snapshots.slice(6).map(agedIds)).toEqual(Array(3).fill(["c1", "c2", "c3"]));
    const aged = snapshots[6].find((m) => m.toolCallId === "c1")!;
    expect(JSON.parse(aged.content)).toMatchObject({
      aged: true,
      results: [{ resultId: "res-q1", url: "https://example.com/q1", title: "Title q1" }],
    });
    expect(JSON.parse(aged.content).hint).toContain("search_index / read_index_chunk");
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

  it("restores the full results in a round without tools and never ages again", async () => {
    const { result, snapshots } = await runSearchRounds({
      toolRounds: 9,
      maxResultChars: 100_000,
    });

    expect(agedIds(snapshots[8])).toEqual(["c1", "c2", "c3"]);
    expect(snapshots).toHaveLength(10);
    expect(agedIds(snapshots[9])).toEqual([]);
    expect(snapshots[9].find((m) => m.toolCallId === "c1")!.content).toBe(
      snapshots[5].find((m) => m.toolCallId === "c1")!.content,
    );
    expect(result).toMatchObject({ ok: true, contextAging: { passes: 1, results: 3 } });
  });

  it("does not age once the provider continues the conversation outside the messages", async () => {
    const { result, snapshots } = await runSearchRounds({
      toolRounds: 11,
      maxResultChars: 400_000,
      continuationFromRound: 7,
    });

    expect(snapshots).toHaveLength(12);
    expect(result).toMatchObject({ ok: true, contextAging: { passes: 1, results: 3 } });
  });

  it("never ages a result whose call id was used twice", () => {
    const content = JSON.stringify({
      ok: true,
      results: [{ resultId: "r", url: "https://e.com", title: "t", snippet: "x".repeat(40_000) }],
    });
    const messages: ChatMessage[] = [{ role: "tool", content, toolCallId: "dup" }];
    const aging = new ThinkingContextAging();
    aging.record([{ id: "dup", name: "search_web", arguments: {} }], 1);
    aging.record([{ id: "dup", name: "search_web", arguments: {} }], 2);

    aging.apply(messages, 30);

    expect(messages[0].content).toBe(content);
    expect(aging.summary).toBeUndefined();
  });
});
