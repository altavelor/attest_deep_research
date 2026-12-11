import { readToolFailureFields } from "@core/agent";
import type { SubAgentSessionTrace } from "@core/diagnostics";
import { AddAttention } from "./attentionQuality";
import { branchRows, stageRows, type StageRow } from "./rows";
import { countOf, recordsOf, textOf } from "./rowReaders";
import { RunFlow } from "./types";

const RUN_TRACE_ANCHOR = "dr-run-trace";
const STAGES_ANCHOR = "dr-stages";
const BRANCHES_ANCHOR = "dr-branches";
const SUB_AGENTS_ANCHOR = "dr-sub-agents";
const LISTED_CALLS = 5;
const LISTED_CODES = 5;

/** Adds the failure of the turn, the tool calls that failed or were skipped, the output-limit hits and the failed steps of sub-agent sessions. */
export function runItems(report: RunFlow, add: AddAttention): void {
  failedRunItem(report, add);
  toolCallItems(report, add);
  outputLimitItem(report, add);
  sessionFailureItems(report, add);
}

function failedRunItem(report: RunFlow, add: AddAttention): void {
  if (report.stats?.status !== "failed") return;
  add(
    "error",
    "run-failed",
    "The turn failed",
    report.stats.terminalReason ?? "No reason was recorded.",
    "",
  );
}

function toolCallItems(report: RunFlow, add: AddAttention): void {
  const calls = recordsOf(report.reasoning?.thinkingLoop?.rounds).flatMap((round) =>
    recordsOf(round.toolCalls).map((call) => ({ call, round: countOf(round.round) })),
  );
  for (const [status, severity, code, title] of [
    ["failed", "warning", "tool-calls-failed", "Tool calls failed"],
    ["skipped", "info", "tool-calls-skipped", "Tool calls skipped"],
  ] as const) {
    const matching = calls.filter((entry) => entry.call.status === status);
    if (matching.length === 0) continue;
    const listed = matching.slice(0, LISTED_CALLS).map(({ call, round }) => {
      const reason = textOf(call.reason);
      const { errorCode } = readToolFailureFields(call);
      const notes = [reason, errorCode === reason ? undefined : errorCode].filter(Boolean);
      return `${textOf(call.name) ?? "unknown"} (round ${round ?? "?"}${notes.length > 0 ? `: ${notes.join(", ")}` : ""})`;
    });
    const more = matching.length - listed.length;
    add(
      severity,
      code,
      `${title}: ${matching.length}`,
      listed.join(", ") + (more > 0 ? ` and ${more} more` : ""),
      RUN_TRACE_ANCHOR,
    );
  }
}

function outputLimitItem(report: RunFlow, add: AddAttention): void {
  const limited = stageRows(report).filter((stage) => (stage.limitedRequests ?? 0) > 0);
  if (limited.length > 0) {
    const extractionOnly = limited.every(
      (stage) => stage.limitedExtractionRequests === stage.limitedRequests,
    );
    add(
      "warning",
      extractionOnly ? "extraction-output-limited" : "stage-output-limited",
      extractionOnly
        ? "Page extraction was cut at its output limit"
        : "Model output was cut at its limit",
      limited.map((stage) => `${stage.stage} (${limitedCounts(stage, extractionOnly)})`).join(", "),
      STAGES_ANCHOR,
    );
    return;
  }
  const hits = countOf(report.usage?.limitedRequests) ?? 0;
  if (hits > 0) {
    add(
      "warning",
      "output-limited",
      "Model output was cut at its limit",
      `${hits} of ${countOf(report.usage?.requests) ?? "?"} requests.`,
      "",
    );
  }
}

function limitedCounts(stage: StageRow, extractionOnly: boolean): string {
  const limited = stage.limitedRequests ?? 0;
  if (extractionOnly || stage.extractionRequests === undefined) return String(limited);
  const extraction = stage.limitedExtractionRequests ?? 0;
  return `${limited - extraction} answer, ${extraction} extraction`;
}

function sessionFailureItems(report: RunFlow, add: AddAttention): void {
  const named = new Set(branchRows(report).map((row) => row.sessionId));
  for (const trace of report.subAgents ?? []) {
    for (const run of trace.runs) {
      const anchor = named.has(trace.sessionId) ? BRANCHES_ANCHOR : SUB_AGENTS_ANCHOR;
      const requests = run.steps.filter((step) => step.kind === "request");
      const cut = requests.filter((step) => step.stopReason === "length").length;
      if (cut > 0) {
        add(
          "warning",
          "sub-agent-output-limited",
          `Model output cut at its limit in ${owner(trace)} (attempt ${run.attempt})`,
          `${cut} of ${requests.length} requests.`,
          anchor,
        );
      }
      const failed = run.steps.filter((step) => step.status === "failed");
      if (failed.length === 0) continue;
      const codes = new Map<string, number>();
      for (const step of failed) {
        const code = step.failureCode ?? step.name ?? "failed";
        codes.set(code, (codes.get(code) ?? 0) + 1);
      }
      const listed = [...codes].slice(0, LISTED_CODES).map(([code, count]) => `${code} ×${count}`);
      add(
        run.status === "completed" ? "info" : "warning",
        "sub-agent-steps-failed",
        `Failed steps in ${owner(trace)} (attempt ${run.attempt}): ${failed.length}`,
        listed.join(", ") + (codes.size > listed.length ? ", …" : ""),
        anchor,
      );
    }
  }
}

function owner(trace: SubAgentSessionTrace): string {
  return trace.branchId ?? trace.sessionId;
}
