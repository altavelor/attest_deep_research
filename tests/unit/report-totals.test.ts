import { totalTokens } from "@apps/obsidian/ui/diagnostics/report/totals";
import { DiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/types";

function report(
  reasoning: [number, number, number, number],
  stages?: { stage: string; inputTokens: number; outputTokens: number }[],
  usage?: unknown,
): DiagnosticReportV3 {
  const [inputTokens, outputTokens, reasoningTokens, cachedInputTokens] = reasoning;
  return {
    reasoning: { tokens: { inputTokens, outputTokens, reasoningTokens, cachedInputTokens } },
    deepResearch: stages ? { tokensByStage: stages } : null,
    usage: usage ?? null,
  } as unknown as DiagnosticReportV3;
}

describe("total tokens", () => {
  const stages = [
    { stage: "plan", inputTokens: 100, outputTokens: 10 },
    { stage: "gather", inputTokens: 200, outputTokens: 20 },
  ];

  it("takes input and output from the run usage that counts child requests and keeps the main loop's reasoning and cached figures apart", () => {
    expect(
      totalTokens(report([50, 5, 7, 20], stages, { inputTokens: 400, outputTokens: 40 })),
    ).toEqual({
      inputTokens: 400,
      outputTokens: 40,
      reasoningTokens: 7,
      cachedInputTokens: 20,
      mainLoopInputTokens: 50,
      source: "usage",
    });
  });

  it("falls back to the reasoning meter with its own reasoning and cached figures when no usage was recorded", () => {
    for (const meter of [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ] as const) {
      expect(totalTokens(report([...meter], stages))?.source).toBe("reasoning");
    }
    expect(totalTokens(report([50, 5, 7, 20], stages))).toEqual({
      inputTokens: 50,
      outputTokens: 5,
      reasoningTokens: 7,
      cachedInputTokens: 20,
      source: "reasoning",
    });
  });

  it("uses the run usage before the stages and ignores usage that holds no token counts", () => {
    const empty = [0, 0, 0, 0] as const;
    expect(totalTokens(report([...empty], stages, { inputTokens: 7, outputTokens: 0 }))).toEqual({
      inputTokens: 7,
      outputTokens: 0,
      source: "usage",
    });
    for (const broken of [{ inputTokens: "7", outputTokens: Number.NaN }, { requests: 3 }, 5]) {
      expect(totalTokens(report([...empty], stages, broken))?.source).toBe("stages");
    }
  });

  it("sums every stage when the reasoning meter is empty", () => {
    expect(totalTokens(report([0, 0, 0, 0], stages))).toEqual({
      inputTokens: 300,
      outputTokens: 30,
      source: "stages",
    });
    expect(
      totalTokens(report([0, 0, 0, 0], [{ stage: "plan", inputTokens: 0, outputTokens: 5 }])),
    ).toEqual({ inputTokens: 0, outputTokens: 5, source: "stages" });
  });

  it("returns null when neither meter recorded tokens", () => {
    expect(totalTokens(report([0, 0, 0, 0]))).toBeNull();
  });
});
