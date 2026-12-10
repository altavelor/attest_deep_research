import { ChatDisplayMessage } from "@core/conversation";
import { StreamItem } from "@apps/obsidian/ui/diagnostics/report/chat/types";
import { answeredAt, askedAt, changedAt, chatReportOf, finishedRun } from "../support/chatReport";
import { isoAt } from "../support/diagnosticReport";

function turnsEveryTen(count: number): ChatDisplayMessage[] {
  return Array.from({ length: count }, (_, index) => [
    askedAt((index + 1) * 10),
    answeredAt((index + 1) * 10 + 1, finishedRun({ runId: `r${index + 1}` })),
  ]).flat();
}

function labelsOf(stream: readonly StreamItem[]): string[] {
  return stream.map((item) =>
    item.kind === "turn"
      ? `turn ${item.number}`
      : item.kind === "settings"
        ? `settings ${item.changes.length}`
        : item.kind,
  );
}

describe("chat report stream", () => {
  it("orders the journal by time, before a turn of the same time, so a late baseline follows the earlier turns", () => {
    const report = chatReportOf(turnsEveryTen(5), [
      changedAt(60, "thinkingLevel", "fast", "deep"),
      { kind: "baseline", at: isoAt(50), values: { thinkingLevel: "fast" } },
    ]);

    expect(labelsOf(report.stream)).toEqual([
      "turn 1",
      "turn 2",
      "turn 3",
      "turn 4",
      "baseline",
      "turn 5",
      "settings 1",
    ]);
    expect(report.stream[4]).toEqual({
      kind: "baseline",
      at: isoAt(50),
      values: { thinkingLevel: "fast" },
    });
    expect(report.coverage.recordedFrom).toBe(isoAt(50));
  });

  it("groups consecutive changes and moves a change made during a run of the chat into its turn", () => {
    const report = chatReportOf(turnsEveryTen(3), [
      changedAt(12, "thinkingLevel", "fast", "deep"),
      changedAt(13, "researchPlanMode", "auto", "review", "r2"),
      changedAt(14, "chatModelProfileId", "a", null),
      changedAt(22, "researchDepth", "balanced", "thorough", "gone"),
    ]);

    expect(labelsOf(report.stream)).toEqual([
      "turn 1",
      "settings 2",
      "turn 2",
      "settings 1",
      "turn 3",
    ]);
    expect(report.stream[1]).toEqual({
      kind: "settings",
      at: isoAt(12),
      changes: [
        { field: "thinkingLevel", from: "fast", to: "deep" },
        { field: "chatModelProfileId", from: "a", to: null },
      ],
    });
    expect(report.stream[2]).toMatchObject({
      during: [{ field: "researchPlanMode", from: "auto", to: "review", during: "r2" }],
    });
    expect(report.stream[3]).toMatchObject({ changes: [{ during: "gone" }] });
    expect(report.coverage.recordedFrom).toBeNull();
  });

  it("places one compaction at the marker unless the journal records compactions", () => {
    const messages: ChatDisplayMessage[] = [
      { ...askedAt(1), compacted: true },
      { ...answeredAt(2), compacted: true },
      answeredAt(5, undefined, {
        kind: "compact-summary",
        content: "Summary",
        compacted: true,
      }),
      ...turnsEveryTen(1),
    ];
    const fromMarker = chatReportOf(messages);
    const withChange = chatReportOf(messages, [changedAt(3, "thinkingLevel", "fast", "deep")]);
    const journalled = chatReportOf(messages, [
      { kind: "history.compacted", at: isoAt(6), compactedCount: 4, automatic: true },
    ]);

    expect(fromMarker.stream[1]).toEqual({
      kind: "compaction",
      at: isoAt(5),
      compactedCount: 2,
      automatic: false,
      fromMarker: true,
    });
    expect(labelsOf(withChange.stream)).toEqual(["turn 1", "settings 1", "compaction", "turn 2"]);
    expect(withChange.stream[2]).toMatchObject({ fromMarker: true });
    expect(labelsOf(journalled.stream)).toEqual(["turn 1", "compaction", "turn 2"]);
    expect(journalled.stream[1]).toEqual({
      kind: "compaction",
      at: isoAt(6),
      compactedCount: 4,
      automatic: true,
      fromMarker: false,
    });
  });
});
