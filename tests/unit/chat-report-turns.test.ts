import { ChatDisplayMessage } from "@core/conversation";
import { TurnItem } from "@apps/obsidian/ui/diagnostics/report/chat/types";
import { answeredAt, askedAt, chatReportOf, finishedRun } from "../support/chatReport";
import { isoAt, minimalDiagnostics, researchDiagnostics } from "../support/diagnosticReport";

function turnsOf(messages: readonly ChatDisplayMessage[], running = false): TurnItem[] {
  return chatReportOf(messages, [], running).stream.filter(
    (item): item is TurnItem => item.kind === "turn",
  );
}

describe("chat report turns", () => {
  it("opens a turn on each user question only and lists the turns that saved no diagnostics", () => {
    const report = chatReportOf([
      answeredAt(0, finishedRun({ runId: "before" })),
      { role: "user", kind: "notice", content: "Model changed", createdAt: isoAt(1) },
      askedAt(2, "x".repeat(250)),
      answeredAt(3, finishedRun()),
      { role: "user", kind: "compact-summary", content: "Summary", createdAt: isoAt(4) },
      askedAt(5, "Second"),
      answeredAt(6),
      { ...askedAt(7, "Third"), kind: "message" },
      answeredAt(8, finishedRun()),
    ]);
    const turns = report.stream.filter((item): item is TurnItem => item.kind === "turn");

    expect(turns.map(({ number, at, status }) => ({ number, at, status }))).toEqual([
      { number: 1, at: isoAt(2), status: "completed" },
      { number: 2, at: isoAt(5), status: "no-diagnostics" },
      { number: 3, at: isoAt(7), status: "completed" },
    ]);
    expect(turns.map((turn) => turn.flows.length)).toEqual([1, 0, 1]);
    expect(turns[0].question).toBe("x".repeat(200));
    expect(report.coverage.turnsWithoutDiagnostics).toEqual([2]);
  });

  it("takes the status of the last run, marks a run without an end and sums every run of a turn", () => {
    const research = researchDiagnostics({
      terminalReason: "stopped",
      hypotheses: [{ hypothesisId: "h-1", status: "inconclusive" }] as never,
    });
    const usage = (inputTokens: number, outputTokens: number) => ({
      inputTokens,
      outputTokens,
      requests: 1,
      limitedRequests: 0,
    });
    const turns = turnsOf(
      [
        askedAt(0),
        answeredAt(1, finishedRun({ durationMs: 1000 }, { usage: usage(10, 2) })),
        answeredAt(
          2,
          finishedRun(
            { status: "failed", durationMs: 500 },
            {
              usage: usage(5, 1),
              deepResearch: research,
              modelName: "gpt",
              executionStrategy: "deep-research",
              toolCapabilities: {
                calls: true,
                choiceRequired: false,
                choiceSpecific: false,
                parallelCalls: false,
              },
              settings: { runMode: "deep-research", thinkingLevel: "deep" },
            },
          ),
        ),
        askedAt(3),
        answeredAt(4, finishedRun({ status: "cancelled" })),
        askedAt(5),
        answeredAt(6, finishedRun({ status: "replaced" })),
        askedAt(7),
        answeredAt(8, minimalDiagnostics()),
        askedAt(9),
        answeredAt(10, minimalDiagnostics()),
      ],
      true,
    );

    expect(turns.map((turn) => turn.status)).toEqual([
      "failed",
      "cancelled",
      "replaced",
      "interrupted",
      "running",
    ]);
    expect(turns[0]).toMatchObject({
      durationMs: 1500,
      inputTokens: 15,
      outputTokens: 3,
      errors: 2,
      warnings: 1,
      mode: "deep-research",
      model: "gpt",
      settings: { runMode: "deep-research", thinkingLevel: "deep" },
    });
    expect(turns[3]).toMatchObject({ mode: "unknown", model: null, settings: null });

    const waiting = chatReportOf([askedAt(0), answeredAt(1, finishedRun()), askedAt(2)], [], true);
    expect(waiting.stream.map((item) => item.kind === "turn" && item.status)).toEqual([
      "completed",
      "running",
    ]);
    expect(waiting.coverage.turnsWithoutDiagnostics).toEqual([]);
    const ended = turnsOf([askedAt(0), answeredAt(1, finishedRun())], true);
    expect(ended.map((turn) => turn.status)).toEqual(["completed"]);
  });
});
