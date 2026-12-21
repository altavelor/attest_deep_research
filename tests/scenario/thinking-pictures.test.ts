import { ThinkingResearchStrategy } from "@application/use-cases/research/strategies/ThinkingResearchStrategy";
import type {
  ResearchExecutionContext,
  ResearchStrategyDeps,
} from "@application/use-cases/research/strategies/ResearchStrategy";
import { createResearchToolRegistry } from "@adapters/research-tools/createResearchToolRegistry";
import type { ModelRoundResult } from "@core/agent";
import { researchModeRetrievalParameters } from "@core/research";
import { collectAsync } from "../support/async";
import { fixedNow } from "../support/factories";
import { fakePictureServices, PICTURE_BASE64 } from "../support/pictureServices";
import { FakeRetriever, scriptedModelRounds } from "../support/researchFakes";

const URL = "https://images.example.org/bridge.png";
const FENCE = '```attest-figure\n{"imageId": "img_1", "crop": [0.1, 0.2, 0.5, 0.4]}\n```';

function toolCall(name: string, args: Record<string, unknown>): ModelRoundResult {
  return {
    items: [{ type: "toolCall", call: { id: "c1", name, arguments: args } }],
    stopReason: "tool_calls",
  };
}

function text(value: string): ModelRoundResult {
  return { items: [{ type: "text", text: value }], stopReason: "complete" };
}

describe("Thinking run with pictures", () => {
  it.each([
    ["a model that views a picture", true],
    ["a model that cannot see", false],
  ])("places a figure with a crop for %s", async (_, sees) => {
    const modelRound = scriptedModelRounds((_request, index) =>
      index === 1
        ? toolCall("fetch_images", { urls: [URL], question: "What spans the river?" })
        : text(`The bridge:\n\n${FENCE}\n\nIt spans the river.`),
    );
    const deps = {
      chatModelName: "m",
      chatOptions: {},
      modelRound,
      modelRoundFactory: () => modelRound,
      searchProvider: { search: async () => [] },
      retriever: new FakeRetriever({ chunks: [], citations: [], usedFallback: false }),
      evidenceLimit: 5,
      toolsetFactory: createResearchToolRegistry,
      toolsEnabled: true,
      toolCapabilities: {
        calls: true,
        choiceRequired: true,
        choiceSpecific: true,
        parallelCalls: true,
      },
      now: fixedNow,
      ...(sees ? { pictures: fakePictureServices() } : {}),
    } as unknown as ResearchStrategyDeps;
    const ctx: ResearchExecutionContext = {
      request: {
        question: "What does the bridge look like?",
        mode: "thinking",
        searchMode: "webOnly",
        includeContextDiagnostics: true,
      },
      question: "What does the bridge look like?",
      searchMode: "webOnly",
      retrieval: researchModeRetrievalParameters("thinking"),
      policy: {
        strategy: "thinking",
        reason: "thinking-eligible",
        requiredTools: [],
        bootstrapChoice: { type: "auto" },
        parallelToolCalls: true,
        supportsSpecificChoice: true,
      },
    };

    const events = await collectAsync(new ThinkingResearchStrategy(deps).execute(ctx));
    const complete = events.find((event) => event.type === "complete");
    if (complete?.type !== "complete") throw new Error("no completion");
    const tools = modelRound.requests[0]!.tools?.map((tool) => tool.function.name) ?? [];

    expect(tools.includes("fetch_images")).toBe(sees);
    if (!sees) {
      expect(complete.answer.artifacts).toBeUndefined();
      return;
    }
    const delivery = modelRound.requests[1]!.messages.at(-1)!;
    expect(delivery).toMatchObject({
      role: "user",
      images: [{ handle: "img_1", mimeType: "image/png", base64: PICTURE_BASE64 }],
    });
    expect(delivery.content).toContain("not from the user");
    expect(delivery.content).toContain("Question: What spans the river?");
    expect(complete.answer.answer).toContain("%%attest-artifact report-chart-1%%");
    expect(complete.answer.artifacts).toMatchObject([
      {
        type: "image-gallery",
        images: [{ fullUrl: URL, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 } }],
      },
    ]);
    const recorded = JSON.stringify([
      complete.answer,
      events.filter((event) => event.type === "tool-call-end"),
    ]);
    expect(recorded).not.toContain(PICTURE_BASE64);
    expect(
      complete.answer.contextDiagnostics?.thinking?.promptDeltas?.some((round) =>
        JSON.stringify(round).includes('"images":1'),
      ),
    ).toBe(true);
  });
});
