import { DiagnosticReportV3 } from "./types";

export interface TotalTokens {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
  source: "reasoning" | "usage" | "stages";
}

/** Returns the run's token total from the reasoning meter, else the run usage meter, else the Deep Research stage meter, else null. */
export function totalTokens(report: DiagnosticReportV3): TotalTokens | null {
  const tokens = report.reasoning?.tokens;
  if (tokens) {
    const inputTokens = tokenCount(tokens.inputTokens);
    const outputTokens = tokenCount(tokens.outputTokens);
    const reasoningTokens = tokenCount(tokens.reasoningTokens);
    if (inputTokens + outputTokens + reasoningTokens > 0) {
      return {
        inputTokens,
        outputTokens,
        reasoningTokens,
        cachedInputTokens: tokenCount(tokens.cachedInputTokens),
        source: "reasoning",
      };
    }
  }
  const usage = sumOf(report.usage ? [report.usage] : []);
  if (usage) return { ...usage, source: "usage" };
  const stages = report.deepResearch?.tokensByStage;
  const summed = sumOf(Array.isArray(stages) ? stages : []);
  return summed && { ...summed, source: "stages" };
}

function sumOf(
  entries: readonly { inputTokens?: unknown; outputTokens?: unknown }[],
): { inputTokens: number; outputTokens: number } | null {
  const inputTokens = entries.reduce((sum, entry) => sum + tokenCount(entry?.inputTokens), 0);
  const outputTokens = entries.reduce((sum, entry) => sum + tokenCount(entry?.outputTokens), 0);
  return inputTokens + outputTokens === 0 ? null : { inputTokens, outputTokens };
}

function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
