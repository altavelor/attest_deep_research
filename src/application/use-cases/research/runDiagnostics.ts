import type { ContextDiagnostics } from "@core/diagnostics";
import type { TokenUsageMeter } from "./TokenUsageMeter";

/**
 * Returns the diagnostics of a finished run with the meter's run total and, for Deep Research, its
 * usage per stage. Diagnostics stay unchanged when the meter reported no usage.
 */
export function attachRunUsage(
  diagnostics: ContextDiagnostics,
  meter: TokenUsageMeter,
): ContextDiagnostics {
  const total = meter.total();
  if (!total) return diagnostics;
  const stages = meter.byStage();
  return {
    ...diagnostics,
    usage: { ...total, ...meter.requestTotals() },
    ...(diagnostics.deepResearch && stages.length > 0
      ? { deepResearch: { ...diagnostics.deepResearch, tokensByStage: stages } }
      : {}),
  };
}
