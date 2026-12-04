import type { SubAgentRunTrace, SubAgentSessionTrace, SubAgentStepTrace } from "@core/diagnostics";
import {
  MAX_TRACE_DROPPED_LABELS,
  MAX_TRACE_RUNS,
  MAX_TRACE_SESSIONS,
  MAX_TRACE_STEPS,
  MAX_TRACE_TOOL_COUNTS,
  TRACE_ARGS_CHARS,
  TRACE_DROPPED_LABEL_CHARS,
  TRACE_LABEL_CHARS,
} from "@core/diagnosticsTrace";
import {
  capRedactedText,
  MAX_TALLY_REASON_CHARS,
  MAX_TALLY_SOURCE_ID_CHARS,
  MAX_WEB_SOURCE_TALLIES,
  SUB_AGENT_STOP_REASONS,
  type WebSourceTally,
} from "@core/research";
import { redactSensitiveText } from "@shared";
import { boundDiagnosticId, boundDiagnosticText } from "@core/research/deepResearch";
import {
  Rec,
  countOf,
  listOf,
  mergeToolCounts,
  recordOf,
  recordsOf,
  textOf,
  timeText,
} from "./rowReaders";

const STEP_KINDS: readonly string[] = ["request", "tool", "phase"];
const STEP_STATUSES: readonly string[] = ["pending", "complete", "failed"];
const STEP_TEXT_BOUNDS = {
  name: (text: string) => text.slice(0, TRACE_LABEL_CHARS),
  label: (text: string) => text.slice(0, TRACE_LABEL_CHARS),
  startedAt: boundDiagnosticId,
  argsSummary: (text: string) => text.slice(0, TRACE_ARGS_CHARS),
  failureCode: boundDiagnosticId,
  message: boundDiagnosticText,
};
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
  return recordsOf(value)
    .slice(-MAX_TRACE_SESSIONS)
    .flatMap((session) => {
      const sessionId = textOf(session.sessionId);
      if (sessionId === undefined) return [];
      const branchId = textOf(session.branchId);
      return [
        {
          sessionId: boundDiagnosticId(sessionId),
          ...(branchId === undefined ? {} : { branchId: boundDiagnosticId(branchId) }),
          description: boundDiagnosticText(textOf(session.description) ?? ""),
          status: boundDiagnosticId(textOf(session.status) ?? ""),
          runs: recordsOf(session.runs).slice(-MAX_TRACE_RUNS).flatMap(runTraceOf),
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
  const dropped = countOf(run.droppedEvidence);
  const labels = droppedLabelsOf(run.droppedLabels);
  return [
    {
      runId: boundDiagnosticId(runId),
      attempt: countOf(run.attempt) ?? 0,
      status: boundDiagnosticId(textOf(run.status) ?? ""),
      startedAt: timeText(run.startedAt) ?? null,
      completedAt: timeText(run.completedAt) ?? null,
      usage: usageOf(recordOf(run.usage) ?? {}),
      terminalReason: boundDiagnosticId(textOf(run.terminalReason) ?? "") || null,
      evidenceCount: countOf(run.evidenceCount) ?? 0,
      ...(admitted === undefined ? {} : { admittedEvidence: admitted }),
      ...(unavailable === undefined ? {} : { unavailableCitations: unavailable }),
      ...(dropped === undefined ? {} : { droppedEvidence: dropped }),
      ...(labels.length > 0 ? { droppedLabels: labels } : {}),
      steps: recordsOf(run.steps).slice(0, MAX_TRACE_STEPS).flatMap(stepOf),
      omittedSteps: countOf(run.omittedSteps) ?? 0,
    },
  ];
}

function droppedLabelsOf(value: unknown): string[] {
  return listOf(value)
    .slice(0, MAX_TRACE_DROPPED_LABELS)
    .flatMap((label) => {
      const text = textOf(label);
      return text === undefined ? [] : [text.slice(0, TRACE_DROPPED_LABEL_CHARS)];
    });
}

function usageOf(usage: Rec): SubAgentRunTrace["usage"] {
  const counts = Object.fromEntries(
    USAGE_COUNTS.flatMap((key) => {
      const count = countOf(usage[key]);
      return count === undefined ? [] : [[key, count]];
    }),
  );
  const toolCounts = recordOf(usage.toolCounts)
    ? Object.fromEntries(
        Object.entries(mergeToolCounts([usage.toolCounts]))
          .slice(0, MAX_TRACE_TOOL_COUNTS)
          .map(([name, count]) => [boundDiagnosticId(name), count]),
      )
    : undefined;
  const webSources = listOf(usage.webSources)
    .slice(0, MAX_WEB_SOURCE_TALLIES)
    .flatMap(sourceTallyOf);
  return {
    ...counts,
    requestCount: countOf(usage.requestCount) ?? 0,
    modelRounds: countOf(usage.modelRounds) ?? 0,
    toolCalls: countOf(usage.toolCalls) ?? 0,
    ...(toolCounts ? { toolCounts } : {}),
    ...(webSources.length > 0 ? { webSources } : {}),
    durationMs: countOf(usage.durationMs) ?? 0,
  };
}

function sourceTallyOf(value: unknown): WebSourceTally[] {
  const tally = recordOf(value);
  if (!tally) return [];
  const sourceId = textOf(tally.sourceId);
  const queried = countOf(tally.queried);
  const empty = countOf(tally.empty);
  const failed = countOf(tally.failed);
  const skipped = countOf(tally.skipped);
  const results = countOf(tally.results);
  if (
    !sourceId ||
    queried === undefined ||
    empty === undefined ||
    failed === undefined ||
    skipped === undefined ||
    results === undefined
  )
    return [];
  const failure = textOf(tally.lastFailure);
  const lastFailure = failure
    ? capRedactedText(redactSensitiveText(failure), MAX_TALLY_REASON_CHARS).text
    : undefined;
  return [
    {
      sourceId: sourceId.slice(0, MAX_TALLY_SOURCE_ID_CHARS),
      queried,
      empty,
      failed,
      skipped,
      results,
      ...(lastFailure ? { lastFailure } : {}),
    },
  ];
}

function stepOf(step: Rec): SubAgentStepTrace[] {
  const kind = textOf(step.kind);
  if (kind === undefined || !STEP_KINDS.includes(kind)) return [];
  const status = textOf(step.status);
  const fields: Record<string, unknown> = {};
  for (const [key, bound] of Object.entries(STEP_TEXT_BOUNDS)) {
    const text = textOf(step[key]);
    if (text !== undefined) fields[key] = bound(text);
  }
  for (const key of STEP_COUNTS) {
    const count = countOf(step[key]);
    if (count !== undefined) fields[key] = count;
  }
  if (status !== undefined && STEP_STATUSES.includes(status)) fields.status = status;
  const stopReason = textOf(step.stopReason);
  if (stopReason !== undefined && SUB_AGENT_STOP_REASONS.includes(stopReason as never)) {
    fields.stopReason = stopReason;
  }
  return [{ kind, ...fields } as SubAgentStepTrace];
}
