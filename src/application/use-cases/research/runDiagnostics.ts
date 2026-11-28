import type { ContextDiagnostics } from "@core/diagnostics";
import type { ResearchRequest } from "@application/contracts/research";
import type { ResearchAnswer } from "@core/answer";
import type { TokenUsageMeter } from "./TokenUsageMeter";

/**
 * Returns the diagnostics of a finished run with the meter's run total and, for Deep Research, its
 * usage per stage. Diagnostics stay unchanged when the meter saw no model request; requests whose
 * providers reported no tokens still count, with zero tokens.
 */
export function attachRunUsage(
  diagnostics: ContextDiagnostics,
  meter: TokenUsageMeter,
): ContextDiagnostics {
  const requests = meter.requestTotals();
  const total =
    meter.total() ?? (requests.requests > 0 ? { inputTokens: 0, outputTokens: 0 } : null);
  if (!total) return diagnostics;
  const stages = meter.byStage();
  return {
    ...diagnostics,
    usage: { ...total, ...requests },
    ...(diagnostics.deepResearch && stages.length > 0
      ? { deepResearch: { ...diagnostics.deepResearch, tokensByStage: stages } }
      : {}),
  };
}

/**
 * Returns the diagnostics with the bounded traces of the sub-agent sessions of the request's parent
 * run. A missing parent, an empty trace list or a failing read leaves the diagnostics unchanged.
 */
export async function attachSubAgentTraces(
  diagnostics: ContextDiagnostics,
  request: ResearchRequest,
): Promise<ContextDiagnostics> {
  try {
    const sessions = await request.subAgentParent?.traceSessions?.();
    return sessions ? { ...diagnostics, subAgentSessions: [...sessions] } : diagnostics;
  } catch {
    return diagnostics;
  }
}

/** Adds the run's token usage, its usage per stage and the sub-agent traces to the diagnostics of an answer. */
export async function withRunDiagnostics(
  answer: ResearchAnswer,
  meter: TokenUsageMeter,
  request: ResearchRequest,
): Promise<ResearchAnswer> {
  const diagnostics = answer.contextDiagnostics;
  if (!diagnostics) return answer;
  const withUsage = attachRunUsage(diagnostics, meter);
  return { ...answer, contextDiagnostics: await attachSubAgentTraces(withUsage, request) };
}
