import type { SubAgentRunTrace, SubAgentSessionTrace, SubAgentStepTrace } from "@core/diagnostics";
import { INDEX_ADD_TOOL, isWebFetchTool, webFetchAttributionMarker } from "@core/agent";
import { isMcpToolName } from "@core/mcp";
import {
  capRedactedText,
  safeSubAgentCode,
  SUB_AGENT_STOP_REASONS,
  UNAVAILABLE_CITATION,
  type SubAgentImportRecord,
  type SubAgentObservationRecord,
  type SubAgentRunSummary,
  type SubAgentSessionRecord,
} from "@core/research";
import {
  boundDiagnosticId,
  boundDiagnosticText,
  parseResearchScope,
} from "@core/research/deepResearch";
import { optionalCount, runUsage, text } from "./sessionTraceFields";
import {
  MAX_TRACE_DROPPED_LABELS,
  MAX_TRACE_RUNS,
  MAX_TRACE_SESSIONS,
  MAX_TRACE_STEPS,
  MAX_TRACE_TOTAL_STEPS,
  TRACE_ARGS_CHARS,
  TRACE_DROPPED_LABEL_CHARS,
  TRACE_LABEL_CHARS,
} from "@core/diagnosticsTrace";
import { ownRecords, sessionDescription, type SubAgentInspectionInputs } from "./inspectionView";

export {
  MAX_TRACE_RUNS,
  MAX_TRACE_SESSIONS,
  MAX_TRACE_STEPS,
  MAX_TRACE_TOTAL_STEPS,
  TRACE_ARGS_CHARS,
  TRACE_LABEL_CHARS,
};

type Row = Record<string, unknown>;
type Redact = (text: string) => string;

interface StepBudget {
  remaining: number;
}

/**
 * Projects the chat's sub-agent sessions of one parent run into bounded step traces of the runs that
 * parent started: per-request tokens, tool calls and the latest phase, redacted and cut. Tool results,
 * prompts, answers and the arguments of MCP calls are never copied, and steps beyond the per-run or total caps are only counted.
 */
export function buildSessionTraces(
  inputs: SubAgentInspectionInputs,
  parentRunId: string,
): SubAgentSessionTrace[] {
  const records = ownRecords(inputs.state)
    .filter((record) => record.session.parentRunId === parentRunId)
    .map((record, position) => ({ record, position }))
    .sort(
      (left, right) =>
        left.record.session.createdAt.localeCompare(right.record.session.createdAt) ||
        left.position - right.position,
    )
    .slice(-MAX_TRACE_SESSIONS)
    .map((entry) => entry.record);
  const observation = groupByRun(inputs.state?.observation ?? []);
  const budget: StepBudget = { remaining: MAX_TRACE_TOTAL_STEPS };
  return records.map((record) => sessionTrace(record, inputs, observation, budget, parentRunId));
}

function groupByRun(
  observation: readonly SubAgentObservationRecord[],
): Map<string, SubAgentObservationRecord[]> {
  const byRun = new Map<string, SubAgentObservationRecord[]>();
  for (const entry of observation) {
    const group = byRun.get(entry.runId);
    if (group) group.push(entry);
    else byRun.set(entry.runId, [entry]);
  }
  return byRun;
}

function sessionTrace(
  record: SubAgentSessionRecord,
  inputs: SubAgentInspectionInputs,
  observation: ReadonlyMap<string, readonly SubAgentObservationRecord[]>,
  budget: StepBudget,
  parentRunId: string,
): SubAgentSessionTrace {
  const { session } = record;
  const scope =
    session.budgetPolicy.type === "required-scope"
      ? parseResearchScope(session.budgetPolicy.scopeId)
      : null;
  const owned = record.runs.filter((run) => run.parentRunId === parentRunId);
  const runs = owned.slice(-MAX_TRACE_RUNS);
  return {
    sessionId: boundDiagnosticId(session.subAgentSessionId),
    ...(scope ? { branchId: boundDiagnosticId(scope.branchId) } : {}),
    description: boundDiagnosticText(sessionDescription(record, inputs.redact)),
    status: session.status,
    runs: runs.map((run) =>
      runTrace(run, inputs, observation.get(run.subAgentRunId) ?? [], budget),
    ),
    omittedRuns: owned.length - runs.length,
  };
}

function runTrace(
  run: SubAgentRunSummary,
  inputs: SubAgentInspectionInputs,
  observation: readonly SubAgentObservationRecord[],
  budget: StepBudget,
): SubAgentRunTrace {
  const steps = runSteps(run, observation, inputs);
  const kept = Math.min(steps.length, MAX_TRACE_STEPS, budget.remaining);
  budget.remaining -= kept;
  const imported = committedImport(inputs, run);
  return {
    runId: boundDiagnosticId(run.subAgentRunId),
    attempt: run.attempt,
    status: run.status,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    usage: runUsage(run.usage, inputs.redact),
    terminalReason: run.terminalReason === null ? null : safeSubAgentCode(run.terminalReason),
    evidenceCount: run.evidenceCount,
    ...(imported
      ? {
          admittedEvidence: imported.aliases.length,
          unavailableCitations: imported.answerText.split(UNAVAILABLE_CITATION).length - 1,
          ...droppedTrace(imported, inputs.redact),
        }
      : {}),
    steps: steps.slice(0, kept),
    omittedSteps: steps.length - kept,
  };
}

function droppedTrace(
  imported: SubAgentImportRecord,
  redact: Redact,
): Pick<SubAgentRunTrace, "droppedEvidence" | "droppedLabels"> {
  const labels = (imported.droppedLabels ?? [])
    .slice(0, MAX_TRACE_DROPPED_LABELS)
    .map((label) => capRedactedText(redact(label), TRACE_DROPPED_LABEL_CHARS).text);
  return {
    ...optionalCount("droppedEvidence", imported.droppedEvidence),
    ...(labels.length > 0 ? { droppedLabels: labels } : {}),
  };
}

function committedImport(
  inputs: SubAgentInspectionInputs,
  run: SubAgentRunSummary,
): SubAgentImportRecord | undefined {
  return (inputs.state?.imports ?? [])
    .filter(
      (entry) =>
        entry.state === "committed" &&
        entry.sessionId === run.subAgentSessionId &&
        entry.runId === run.subAgentRunId,
    )
    .pop();
}

function runSteps(
  run: SubAgentRunSummary,
  observation: readonly SubAgentObservationRecord[],
  inputs: SubAgentInspectionInputs,
): SubAgentStepTrace[] {
  const own = observation.filter((entry) => entry.sessionId === run.subAgentSessionId);
  const requests = own.filter((entry) => entry.kind === "usage").flatMap(requestStep);
  const tools = own
    .filter((entry) => entry.kind === "tool-start" || entry.kind === "tool-end")
    .map((entry, position) => ({ entry, position, order: toolOrder(entry, position) }))
    .sort((left, right) => left.order - right.order || left.position - right.position)
    .map(({ entry }) => toolStep(entry, inputs));
  const phases = own
    .filter((entry) => entry.kind === "phase")
    .map((entry) => phaseStep(entry, inputs.redact));
  return [...requests, ...tools, ...phases];
}

function requestStep(entry: SubAgentObservationRecord): SubAgentStepTrace[] {
  if (entry.evicted) return [];
  const usage = (entry.payload as Row | null)?.usage as Row | undefined;
  if (typeof usage !== "object" || usage === null) return [];
  return [
    {
      kind: "request",
      ...optionalCount("inputTokens", usage.inputTokens),
      ...optionalCount("outputTokens", usage.outputTokens),
      ...stopReasonOf((entry.payload as Row | null)?.stopReason),
    },
  ];
}

function stopReasonOf(value: unknown): Pick<SubAgentStepTrace, "stopReason"> {
  return SUB_AGENT_STOP_REASONS.includes(value as never)
    ? { stopReason: value as SubAgentStepTrace["stopReason"] }
    : {};
}

function toolOrder(entry: SubAgentObservationRecord, position: number): number {
  const sequence = (entry.payload as Row | null)?.sequence;
  return typeof sequence === "number" && Number.isFinite(sequence) ? sequence : position + 1;
}

function toolStep(
  entry: SubAgentObservationRecord,
  inputs: SubAgentInspectionInputs,
): SubAgentStepTrace {
  const payload = entry.payload as Row | null;
  if (!payload || entry.evicted) return { kind: "tool", message: "evicted" };
  const { redact, debug } = inputs;
  const status = payload.status;
  const known = status === "pending" || status === "complete" || status === "failed";
  const started = typeof payload.startedAt === "string" ? payload.startedAt : undefined;
  const completed = typeof payload.completedAt === "string" ? payload.completedAt : undefined;
  const duration = started && completed ? Date.parse(completed) - Date.parse(started) : NaN;
  const badge = payload.badge as Row | undefined;
  const round = payload.round;
  const attribution =
    status === "complete" && isWebFetchTool(payload.name)
      ? webFetchAttributionMarker(payload.resultSummary)
      : undefined;
  return {
    kind: "tool",
    ...text("name", payload.name, redact, TRACE_LABEL_CHARS),
    ...text("label", payload.label, redact, TRACE_LABEL_CHARS),
    ...(typeof round === "number" && Number.isSafeInteger(round) && round >= 0 ? { round } : {}),
    ...(known ? { status } : {}),
    ...(started ? { startedAt: boundDiagnosticId(started) } : {}),
    ...(Number.isFinite(duration) && duration >= 0 ? { durationMs: duration } : {}),
    ...(debug &&
    typeof payload.args === "object" &&
    payload.args !== null &&
    !(
      typeof payload.name === "string" &&
      (isMcpToolName(payload.name) || payload.name === INDEX_ADD_TOOL)
    )
      ? {
          argsSummary: capRedactedText(redact(JSON.stringify(payload.args)), TRACE_ARGS_CHARS).text,
        }
      : {}),
    ...(debug && typeof payload.resultJson === "string"
      ? { resultChars: payload.resultJson.length }
      : {}),
    ...(status === "failed" && typeof badge?.text === "string"
      ? { failureCode: safeSubAgentCode(redact(badge.text)) }
      : {}),
    ...(attribution ? { message: boundDiagnosticText(redact(attribution)) } : {}),
  };
}

function phaseStep(entry: SubAgentObservationRecord, redact: Redact): SubAgentStepTrace {
  const payload = entry.payload as Row | null;
  if (!payload || entry.evicted) return { kind: "phase", message: "evicted" };
  return {
    kind: "phase",
    ...(typeof payload.phase === "string"
      ? { message: boundDiagnosticText(redact(payload.phase)) }
      : {}),
    ...(typeof payload.occurredAt === "string"
      ? { startedAt: boundDiagnosticId(payload.occurredAt) }
      : {}),
  };
}
