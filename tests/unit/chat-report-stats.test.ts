import { DeepResearchDiagnostics } from "@core/diagnostics";
import { answeredAt, askedAt, changedAt, chatReportOf, finishedRun } from "../support/chatReport";
import { isoAt, researchDiagnostics, researchWork } from "../support/diagnosticReport";

function researchTurn(seconds: number, research: Partial<DeepResearchDiagnostics>) {
  return [
    askedAt(seconds),
    answeredAt(seconds + 1, finishedRun({}, { deepResearch: researchDiagnostics(research) })),
  ];
}

describe("chat report statistics", () => {
  it("sums the turns, counts compactions and counts a turn without a mode or model as unknown", () => {
    const run = (runId: string) =>
      finishedRun(
        { runId, durationMs: 400 },
        {
          modelName: "gpt",
          usage: { inputTokens: 7, outputTokens: 3, requests: 1, limitedRequests: 0 },
        },
      );
    const report = chatReportOf(
      [askedAt(0), answeredAt(1, run("r1")), askedAt(2), answeredAt(3, run("r2")), askedAt(4)],
      [
        changedAt(1, "thinkingLevel", "fast", "deep"),
        { kind: "history.compacted", at: isoAt(3), compactedCount: 2, automatic: false },
      ],
    );

    expect(report.stats).toEqual({
      turns: 3,
      withDiagnostics: 2,
      durationMs: 800,
      inputTokens: 14,
      outputTokens: 6,
      errors: 0,
      warnings: 0,
      compactions: 1,
      byMode: { instant: 2, unknown: 1 },
      byModel: { gpt: 2, unknown: 1 },
    });
  });

  it("repeats a problem seen in two turns or more, at its highest severity, errors first", () => {
    const inconclusive = [{ hypothesisId: "h-1", status: "inconclusive" }] as never;
    const failed = (workId: string) => researchWork({ workId, state: "failed" });
    const skipped = (workId: string) => researchWork({ workId, state: "skipped" });
    const report = chatReportOf([
      ...researchTurn(0, {
        terminalReason: "stopped",
        hypotheses: inconclusive,
        budget: { closedReason: "user" } as never,
        works: [failed("w-1"), skipped("w-2"), skipped("w-3")],
      }),
      ...researchTurn(10, {
        terminalReason: "stopped",
        hypotheses: inconclusive,
        budget: { closedReason: "rounds" } as never,
      }),
      ...researchTurn(20, {
        budget: { closedReason: "user" } as never,
        works: [failed("w-9")],
      }),
    ]);

    expect(report.repeated).toEqual([
      {
        code: "research-terminal",
        title: "Research ended early",
        severity: "error",
        turns: [1, 2],
      },
      {
        code: "branch-failed",
        title: "Branch failed: b-1 (w-1)",
        severity: "error",
        turns: [1, 3],
      },
      { code: "budget-closed", title: "Budget closed", severity: "warning", turns: [1, 2, 3] },
      {
        code: "hypotheses-open",
        title: "Inconclusive hypotheses",
        severity: "warning",
        turns: [1, 2],
      },
    ]);
  });
});
