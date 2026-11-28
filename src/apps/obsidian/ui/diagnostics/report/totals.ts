import { DiagnosticReportV3 } from "./types";

export interface TotalTokens {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
  source: "reasoning" | "stages";
}

/** Returns the run's token total from the reasoning meter, else the Deep Research stage meter, else null. */
export function totalTokens(report: DiagnosticReportV3): TotalTokens | null {
  const tokens = report.reasoning?.tokens;
  if (tokens && tokens.inputTokens + tokens.outputTokens + tokens.reasoningTokens > 0) {
    return {
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      reasoningTokens: tokens.reasoningTokens,
      cachedInputTokens: tokens.cachedInputTokens,
      source: "reasoning",
    };
  }
  const stages = report.deepResearch?.tokensByStage ?? [];
  const inputTokens = stages.reduce((sum, stage) => sum + stage.inputTokens, 0);
  const outputTokens = stages.reduce((sum, stage) => sum + stage.outputTokens, 0);
  if (inputTokens + outputTokens === 0) return null;
  return { inputTokens, outputTokens, source: "stages" };
}
