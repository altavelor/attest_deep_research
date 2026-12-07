import { ContextDiagnostics } from "@core/diagnostics";
import { buildRunFlow } from "./chat/runFlow";
import { RunFlow } from "./types";

/** Builds the redacted flow of one run; kept until the per-run report entry points are removed. */
export function buildDiagnosticReportV3(saved: ContextDiagnostics): RunFlow {
  return buildRunFlow(saved);
}
