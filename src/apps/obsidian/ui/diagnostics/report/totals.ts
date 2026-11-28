import { DiagnosticReportV3 } from "./types";

export interface TotalTokens {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
  mainLoopInputTokens?: number;
  source: "reasoning" | "usage" | "stages";
}

/**
 * Returns the run's input and output total from the run usage meter, which also counts sub-agent
 * and Deep Research stage requests, else from the reasoning meter, else from the stage meter, else
 * null. Reasoning and cached tokens come from the reasoning meter and cover the main loop only.
 */
export function totalTokens(report: DiagnosticReportV3): TotalTokens | null {
  const tokens = report.reasoning?.tokens;
  const main = tokens && {
    inputTokens: tokenCount(tokens.inputTokens),
    outputTokens: tokenCount(tokens.outputTokens),
    reasoningTokens: tokenCount(tokens.reasoningTokens),
    cachedInputTokens: tokenCount(tokens.cachedInputTokens),
  };
  const mainRecorded = main && main.inputTokens + main.outputTokens + main.reasoningTokens > 0;
  const usage = sumOf(report.usage ? [report.usage] : []);
  if (usage) {
    return {
      ...usage,
      ...(mainRecorded
        ? {
            reasoningTokens: main.reasoningTokens,
            cachedInputTokens: main.cachedInputTokens,
            mainLoopInputTokens: main.inputTokens,
          }
        : {}),
      source: "usage",
    };
  }
  if (mainRecorded) return { ...main, source: "reasoning" };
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
