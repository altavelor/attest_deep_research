import { totalTokens } from "@apps/obsidian/ui/diagnostics/report/totals";
import { DiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/types";

function report(
  reasoning: [number, number, number, number],
  stages?: { stage: string; inputTokens: number; outputTokens: number }[],
): DiagnosticReportV3 {
  const [inputTokens, outputTokens, reasoningTokens, cachedInputTokens] = reasoning;
  return {
    reasoning: { tokens: { inputTokens, outputTokens, reasoningTokens, cachedInputTokens } },
    deepResearch: stages ? { tokensByStage: stages } : null,
  } as unknown as DiagnosticReportV3;
}

describe("total tokens", () => {
  const stages = [
    { stage: "plan", inputTokens: 100, outputTokens: 10 },
    { stage: "gather", inputTokens: 200, outputTokens: 20 },
  ];

  it("prefers the reasoning meter over the stage meter and keeps its reasoning and cached figures", () => {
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
