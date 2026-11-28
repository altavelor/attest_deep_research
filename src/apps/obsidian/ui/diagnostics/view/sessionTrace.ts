import type { SubAgentRunTrace, SubAgentSessionTrace, SubAgentStepTrace } from "@core/diagnostics";
import { formatCount, formatDuration } from "../report/format";
import { badge, dataTable, joined, mono } from "./primitives";
import { ReportChild, ReportNode, el, withAttrs } from "./tree";

const NONE = "—";

interface StepGroup {
  step: SubAgentStepTrace;
  count: number;
  durationMs?: number;
}

/**
 * Draws one sub-agent session as a disclosure: a summary line of steps, requests, tokens and failures,
 * then each run with its header and its steps. It is open when a step or a run failed.
 */
export function sessionTraceNode(trace: SubAgentSessionTrace): ReportNode {
  const steps = trace.runs.flatMap((run) => run.steps);
  const requests = steps.filter((step) => step.kind === "request");
  const failed = steps.filter((step) => step.status === "failed").length;
  const tokens = (key: "inputTokens" | "outputTokens") =>
    formatCount(requests.reduce((sum, step) => sum + (step[key] ?? 0), 0));
  const summary = `${steps.length} steps · ${requests.length} requests · ${tokens("inputTokens")} / ${tokens("outputTokens")} tokens · ${failed} failed`;
  const open = failed > 0 || trace.runs.some((run) => run.status === "failed");
  const node = el(
    "details",
    "dr-trace",
    el("summary", undefined, summary),
    el(
      "p",
      "dr-muted",
      joined(
        [mono(trace.sessionId), trace.branchId, trace.description, trace.status].filter(Boolean),
        " · ",
      ),
    ),
    trace.omittedRuns > 0 && el("p", "dr-note", `${trace.omittedRuns} earlier runs omitted`),
    ...trace.runs.map(runNode),
  );
  return open ? withAttrs(node, { open: "" }) : node;
}

function runNode(run: SubAgentRunTrace): ReportNode {
  const { usage } = run;
  const tokens = `${orNone(usage.inputTokens, formatCount)} / ${orNone(usage.outputTokens, formatCount)} tokens`;
  const header = [
    `Run ${run.runId}`,
    `attempt ${run.attempt}`,
    run.status,
    formatDuration(usage.durationMs),
    tokens,
    `${usage.requestCount} requests`,
    `${run.evidenceCount} evidence`,
    run.admittedEvidence !== undefined && `${run.admittedEvidence} admitted`,
    run.unavailableCitations !== undefined && `${run.unavailableCitations} unavailable citations`,
    !!run.droppedEvidence && `${run.droppedEvidence} dropped`,
    run.terminalReason !== null && `ended: ${run.terminalReason}`,
  ];
  return el(
    "div",
    undefined,
    el(
      "p",
      "dr-muted",
      joined(
        header.filter((part) => part !== false),
        " · ",
      ),
    ),
    run.steps.length > 0 &&
      dataTable(
        ["Step", "Round", "Status", "Duration", "In / out", "Detail"],
        groupSteps(run.steps).map(stepCells),
        "dr-steps",
      ),
    run.omittedSteps > 0 && el("p", "dr-note", `${run.omittedSteps} more steps omitted`),
    run.droppedLabels && droppedLabelsNode(run.droppedLabels, run.droppedEvidence),
  );
}

function droppedLabelsNode(labels: readonly string[], total: number | undefined): ReportNode {
  const more = total !== undefined && total > labels.length ? ` of ${total}` : "";
  return el(
    "details",
    undefined,
    el("summary", undefined, `Dropped evidence labels (${labels.length}${more})`),
    el("p", "dr-muted", joined(labels.map(mono), ", ")),
  );
}

function groupSteps(steps: readonly SubAgentStepTrace[]): StepGroup[] {
  const groups: StepGroup[] = [];
  for (const step of steps) {
    const last = groups.at(-1);
    if (last && step.status !== "failed" && sameCall(last.step, step)) {
      last.count += 1;
      if (step.durationMs !== undefined) {
        last.durationMs = (last.durationMs ?? 0) + step.durationMs;
      }
      continue;
    }
    groups.push({ step, count: 1, durationMs: step.durationMs });
  }
  return groups;
}

function sameCall(left: SubAgentStepTrace, right: SubAgentStepTrace): boolean {
  return (
    left.kind === "tool" &&
    right.kind === "tool" &&
    left.message === undefined &&
    right.message === undefined &&
    left.round === right.round &&
    left.name === right.name &&
    left.status === right.status
  );
}

function stepCells({ step, count, durationMs }: StepGroup): ReportChild[] {
  const name = step.kind === "tool" ? (step.name ?? "tool") : step.kind;
  return [
    count > 1 ? `${name} ×${count}` : name,
    orNone(step.round),
    statusCell(step.status),
    orNone(durationMs, formatDuration),
    step.kind === "request"
      ? `${orNone(step.inputTokens, formatCount)} / ${orNone(step.outputTokens, formatCount)}`
      : NONE,
    count > 1 ? NONE : detailCell(step),
  ];
}

function statusCell(status: SubAgentStepTrace["status"]): ReportChild {
  if (status === "failed") return badge("failed", "danger");
  if (status === "pending") return badge("pending", "warning");
  return status ?? NONE;
}

function detailCell(step: SubAgentStepTrace): ReportNode {
  return el(
    "div",
    undefined,
    step.label,
    step.message,
    step.failureCode && el("div", "dr-cell-warning", step.failureCode),
    step.stopReason &&
      el(
        "div",
        step.stopReason === "length" || step.stopReason === "error"
          ? "dr-cell-warning"
          : "dr-muted",
        `stop: ${step.stopReason}`,
      ),
    step.argsSummary && el("div", undefined, mono(step.argsSummary)),
    step.resultChars !== undefined && el("div", "dr-muted", `${step.resultChars} chars result`),
  );
}

function orNone<T extends string | number>(
  value: T | undefined,
  format: (value: T) => string = String,
): string {
  return value === undefined ? NONE : format(value);
}
