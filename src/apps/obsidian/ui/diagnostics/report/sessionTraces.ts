import type { SubAgentRunTrace, SubAgentSessionTrace, SubAgentStepTrace } from "@core/diagnostics";
import { Rec, countOf, mergeToolCounts, recordOf, recordsOf, textOf, timeText } from "./rowReaders";

const STEP_KINDS: readonly string[] = ["request", "tool", "phase"];
const STEP_STATUSES: readonly string[] = ["pending", "complete", "failed"];
const STEP_TEXTS = ["name", "label", "startedAt", "argsSummary", "failureCode", "message"] as const;
const STEP_COUNTS = ["round", "durationMs", "resultChars", "inputTokens", "outputTokens"] as const;
const USAGE_COUNTS = [
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "cachedInputTokens",
  "searchCalls",
] as const;

/** Returns the saved session traces whose fields have the expected types; an unreadable entry or field is left out. */
export function sessionTracesOf(value: unknown): SubAgentSessionTrace[] {
  return recordsOf(value).flatMap((session) => {
    const sessionId = textOf(session.sessionId);
    if (sessionId === undefined) return [];
    const branchId = textOf(session.branchId);
    return [
      {
        sessionId,
        ...(branchId === undefined ? {} : { branchId }),
        description: textOf(session.description) ?? "",
        status: textOf(session.status) ?? "",
        runs: recordsOf(session.runs).flatMap(runTraceOf),
        omittedRuns: countOf(session.omittedRuns) ?? 0,
      },
    ];
  });
}

function runTraceOf(run: Rec): SubAgentRunTrace[] {
  const runId = textOf(run.runId);
  if (runId === undefined) return [];
  const admitted = countOf(run.admittedEvidence);
  const unavailable = countOf(run.unavailableCitations);
  return [
    {
      runId,
      attempt: countOf(run.attempt) ?? 0,
      status: textOf(run.status) ?? "",
      startedAt: timeText(run.startedAt) ?? null,
      completedAt: timeText(run.completedAt) ?? null,
      usage: usageOf(recordOf(run.usage) ?? {}),
      terminalReason: textOf(run.terminalReason) ?? null,
      evidenceCount: countOf(run.evidenceCount) ?? 0,
      ...(admitted === undefined ? {} : { admittedEvidence: admitted }),
      ...(unavailable === undefined ? {} : { unavailableCitations: unavailable }),
      steps: recordsOf(run.steps).flatMap(stepOf),
      omittedSteps: countOf(run.omittedSteps) ?? 0,
    },
  ];
}

function usageOf(usage: Rec): SubAgentRunTrace["usage"] {
  const counts = Object.fromEntries(
    USAGE_COUNTS.flatMap((key) => {
      const count = countOf(usage[key]);
      return count === undefined ? [] : [[key, count]];
    }),
  );
  const toolCounts = recordOf(usage.toolCounts) ? mergeToolCounts([usage.toolCounts]) : undefined;
  return {
    ...counts,
    requestCount: countOf(usage.requestCount) ?? 0,
    modelRounds: countOf(usage.modelRounds) ?? 0,
    toolCalls: countOf(usage.toolCalls) ?? 0,
    ...(toolCounts ? { toolCounts } : {}),
    durationMs: countOf(usage.durationMs) ?? 0,
  };
}

function stepOf(step: Rec): SubAgentStepTrace[] {
  const kind = textOf(step.kind);
  if (kind === undefined || !STEP_KINDS.includes(kind)) return [];
  const status = textOf(step.status);
  const fields: Record<string, unknown> = {};
  for (const key of STEP_TEXTS) {
    const text = textOf(step[key]);
    if (text !== undefined) fields[key] = text;
  }
  for (const key of STEP_COUNTS) {
    const count = countOf(step[key]);
    if (count !== undefined) fields[key] = count;
  }
  if (status !== undefined && STEP_STATUSES.includes(status)) fields.status = status;
  return [{ kind, ...fields } as SubAgentStepTrace];
}
