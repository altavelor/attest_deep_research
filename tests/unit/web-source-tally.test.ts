import { expect, it } from "vitest";
import type { WebSourceDiagnostic, WebSourceSelectionDiagnostics } from "@core/diagnostics";
import { addWebSourceSelection } from "@core/research/subAgent/webSourceTally";

it("counts each selected source outcome and bounds the sources and last failure", () => {
  const selection = (
    rows: readonly Pick<
      WebSourceDiagnostic,
      "sourceId" | "outcome" | "returnedResults" | "reason" | "started"
    >[],
  ): WebSourceSelectionDiagnostics => ({
    mode: "thinking",
    deadlineMs: 1000,
    perSourceLimit: 3,
    deadlineExceeded: false,
    cancelled: false,
    sources: rows.map((source) => ({ ...source, label: source.sourceId, activation: "always" })),
  });
  const initial = addWebSourceSelection(
    [],
    selection([
      { sourceId: "ddg", outcome: "queried", returnedResults: 3 },
      { sourceId: "brave", outcome: "deadline-exceeded", reason: "deadline", started: true },
      { sourceId: "late", outcome: "deadline-exceeded", started: false },
      { sourceId: `${"a".repeat(79)}{"apiKey":"fake-source"}`, outcome: "failed" },
      { sourceId: "excluded", outcome: "excluded" },
      { sourceId: "filtered", outcome: "intent-filtered" },
      { sourceId: "cancelled", outcome: "cancelled" },
    ]),
  );
  const longReason = "x".repeat(120);
  const tallies = addWebSourceSelection(
    initial,
    selection([
      { sourceId: "ddg", outcome: "queried", returnedResults: 0 },
      { sourceId: "ddg", outcome: "failed", reason: "challenge" },
      { sourceId: "ddg", outcome: "health-skipped", reason: longReason + "y", started: false },
      ...Array.from({ length: 15 }, (_, index) => ({
        sourceId: `other-${index}`,
        outcome: "queried" as const,
        returnedResults: 1,
      })),
      { sourceId: "brave", outcome: "queried", returnedResults: 1 },
      { sourceId: "brave", outcome: "deadline-exceeded" },
    ]),
  );

  expect(initial[0]).toMatchObject({ queried: 1, empty: 0, failed: 0, skipped: 0, results: 3 });
  expect(initial[1]?.lastFailure).toBe("deadline");
  expect(tallies.slice(0, 2)).toEqual([
    {
      sourceId: "ddg",
      queried: 2,
      empty: 1,
      failed: 1,
      skipped: 1,
      results: 3,
      lastFailure: longReason,
    },
    {
      sourceId: "brave",
      queried: 1,
      empty: 0,
      failed: 2,
      skipped: 0,
      results: 1,
      lastFailure: "deadline-exceeded",
    },
  ]);
  expect(tallies.slice(2).map(({ sourceId }) => sourceId)).toEqual(
    Array.from({ length: 14 }, (_, index) => `other-${index}`),
  );
});
