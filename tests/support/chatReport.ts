import { ContextDiagnostics, RunDiagnostics } from "@core/diagnostics";
import { isoAt, minimalDiagnostics } from "./diagnosticReport";

/** Builds the saved diagnostics of a finished run with the given run fields and diagnostics fields. */
export function finishedRun(
  run: Partial<RunDiagnostics> = {},
  overrides: Partial<ContextDiagnostics> = {},
): ContextDiagnostics {
  return minimalDiagnostics({
    ...overrides,
    run: {
      runId: "run-1",
      answerId: "a-1",
      status: "completed",
      startedAt: isoAt(0),
      durationMs: 1000,
      lastPhase: "answer",
      timeline: [],
      ...run,
    },
  });
}
