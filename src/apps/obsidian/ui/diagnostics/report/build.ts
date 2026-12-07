import { ContextDiagnostics } from "@core/diagnostics";
import { buildRunFlow } from "./chat/runFlow";
import { DiagnosticReportV3 } from "./types";

/** Builds the redacted report of one run; kept for the per-message entry points until they retire. */
export function buildDiagnosticReportV3(saved: ContextDiagnostics): DiagnosticReportV3 {
  return buildRunFlow(saved);
}
