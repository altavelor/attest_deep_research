import {
  appendJournalEntries,
  diffSettings,
  emptyJournal,
  MAX_JOURNAL_ENTRIES,
  type JournalEntry,
} from "@core/diagnosticsJournal";

const baseline: JournalEntry = {
  kind: "baseline",
  at: "2026-12-07T10:00:00.000Z",
  values: { searchMode: "indexAndWeb" },
};

function compactions(from: number, count: number): JournalEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "history.compacted",
    at: `t${from + index}`,
    compactedCount: from + index,
    automatic: false,
  }));
}

it("keeps the baseline and the newest entries at the cap, counts the dropped ones and never mutates", () => {
  const full = appendJournalEntries(emptyJournal(), [
    baseline,
    ...compactions(1, MAX_JOURNAL_ENTRIES - 1),
  ]);
  const frozen = structuredClone(full);

  const overflowing = appendJournalEntries(full, compactions(MAX_JOURNAL_ENTRIES, 2));
  const withoutBaseline = appendJournalEntries(
    { entries: compactions(0, MAX_JOURNAL_ENTRIES), omitted: Number.MAX_SAFE_INTEGER },
    compactions(MAX_JOURNAL_ENTRIES, 1),
  );

  expect(full).toEqual({ entries: [baseline, ...compactions(1, 499)], omitted: 0 });
  expect(full).toEqual(frozen);
  expect(overflowing).toEqual({
    entries: [baseline, ...compactions(3, MAX_JOURNAL_ENTRIES - 1)],
    omitted: 2,
  });
  expect(withoutBaseline).toEqual({
    entries: compactions(1, MAX_JOURNAL_ENTRIES),
    omitted: Number.MAX_SAFE_INTEGER,
  });
});

it("lists changed settings in field order with null for a missing side and skips equal values", () => {
  expect(
    diffSettings(
      {
        thinkingLevel: "low",
        searchMode: "indexOnly",
        chatModelProfileId: "a",
        contextMode: "include",
      },
      {
        thinkingLevel: "high",
        searchMode: "indexOnly",
        indexProfileId: "i",
        contextMode: "include",
      },
    ),
  ).toEqual([
    { field: "chatModelProfileId", from: "a", to: null },
    { field: "indexProfileId", from: null, to: "i" },
    { field: "thinkingLevel", from: "low", to: "high" },
  ]);
});
