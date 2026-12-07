import { parseDiagnosticJournal } from "@core/chat/diagnosticJournal";
import { MAX_JOURNAL_ENTRIES } from "@core/diagnosticsJournal";

const AT = "2026-12-07T10:00:00.000Z".padEnd(40, "Z");
const VALUE = "v".repeat(120);
const baseline = {
  kind: "baseline",
  at: AT,
  values: { searchMode: "indexAndWeb", thinkingLevel: VALUE },
};
const change = {
  kind: "settings.changed",
  at: AT,
  field: "researchPlanMode",
  from: null,
  to: VALUE,
  during: "d".repeat(80),
};
const compaction = {
  kind: "history.compacted",
  at: AT,
  compactedCount: 1_000_000,
  automatic: true,
};

it("rebuilds valid entries and applies the live cap while keeping the stored omitted count", () => {
  const changes = Array.from({ length: MAX_JOURNAL_ENTRIES }, (_, index) => ({
    kind: "settings.changed",
    at: `t${index}`,
    field: "searchMode",
    from: "none",
    to: "webOnly",
  }));

  expect(
    parseDiagnosticJournal({
      entries: [
        { ...baseline, extra: 1 },
        { ...change, extra: 1 },
        { ...compaction, extra: 1 },
        { ...compaction, compactedCount: 0 },
      ],
      omitted: 0,
    }),
  ).toStrictEqual({
    entries: [baseline, change, compaction, { ...compaction, compactedCount: 0 }],
    omitted: 0,
  });
  expect(parseDiagnosticJournal({ entries: [baseline, ...changes], omitted: 5 })).toStrictEqual({
    entries: [baseline, ...changes.slice(1)],
    omitted: 6,
  });
});

it("drops and counts damaged entries and rejects a journal of the wrong shape", () => {
  const damaged = [
    null,
    [],
    { ...compaction, kind: "settings.reset" },
    { ...compaction, at: `${AT}Z` },
    { ...compaction, at: 1 },
    { ...compaction, compactedCount: 1_000_001 },
    { ...compaction, compactedCount: -1 },
    { ...compaction, compactedCount: 1.5 },
    { ...compaction, automatic: "yes" },
    { ...change, field: "apiKey" },
    { ...change, from: `${VALUE}v` },
    { ...change, to: 3 },
    { ...change, during: `${change.during}d` },
    { ...baseline, values: { ...baseline.values, apiKey: "x" } },
    { ...baseline, values: JSON.parse('{"__proto__":"indexOnly"}') },
    { ...baseline, values: { searchMode: `${VALUE}v` } },
    { ...baseline, values: { searchMode: 1 } },
    { ...baseline, values: [] },
  ];

  const parsed = parseDiagnosticJournal({ entries: [...damaged, compaction], omitted: 2 });

  expect(parsed).toEqual({ entries: [compaction], omitted: 2 + damaged.length });
  expect(parseDiagnosticJournal({ entries: [null], omitted: 0 })).toEqual({
    entries: [],
    omitted: 1,
  });
  expect(parseDiagnosticJournal({ entries: [null], omitted: Number.MAX_SAFE_INTEGER })).toEqual({
    entries: [],
    omitted: Number.MAX_SAFE_INTEGER,
  });
  for (const wrongShape of [
    undefined,
    "journal",
    [],
    { entries: {}, omitted: 0 },
    { entries: [compaction] },
    { entries: [compaction], omitted: -1 },
    { entries: [compaction], omitted: 0.5 },
    { entries: [compaction], omitted: "0" },
    { entries: [], omitted: 0 },
  ]) {
    expect(parseDiagnosticJournal(wrongShape)).toBeUndefined();
  }
});
