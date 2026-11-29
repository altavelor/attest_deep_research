import { Scorecard } from "@apps/obsidian/ui/diagnostics/report/quality";
import { qualityNode } from "@apps/obsidian/ui/diagnostics/view/quality";
import { findAll, plainText } from "../support/reportTree";

const row = (overrides: Partial<Scorecard["total"]> = {}) => ({
  branchId: "b-1",
  title: "Pricing",
  found: 4,
  admitted: 4,
  dropped: 0,
  opened: 2,
  citedByFinding: 1,
  unread: null,
  citedUnread: null,
  openedPercent: 50,
  readPercent: 50,
  ...overrides,
});

function scorecard(overrides: Partial<Scorecard> = {}): Scorecard {
  return {
    funnel: [row({ opened: null, readPercent: null })],
    total: row({ title: "Total", opened: null, readPercent: null }),
    citedByReport: null,
    integrity: {
      unavailableCitations: 3,
      removedCitations: null,
      uncitedFindings: 1,
      uncitedBranches: 0,
    },
    statementCoveragePercent: null,
    citationsPer100Words: 2.5,
    verification: {
      supported: 1,
      conflicted: 0,
      unsupported: 0,
      unresolved: 0,
      uncoveredObjectives: 0,
    },
    efficiency: { tokensPerCitedSource: null, shallowBranches: [] },
    ...overrides,
  };
}

const textOf = (card: Scorecard) => plainText(qualityNode(card)!);
const warnings = (card: Scorecard) =>
  findAll(qualityNode(card), (element) => element.cls === "dr-cell-warning");

describe("quality card groups", () => {
  it("draws only the rows that have a value and notes a group only when it has none", () => {
    const sparse = textOf(scorecard());

    expect(sparse).toContain("Unavailable citations3");
    expect(sparse).toContain("Findings without citations1");
    expect(sparse).not.toContain("Citations removed from the report");
    expect(sparse).not.toContain("Branches without cited sources");
    expect(sparse).toContain("Citations per 100 words2.5");
    expect(sparse).not.toContain("Sentences with a citation");
    expect(sparse).not.toContain("Objectives covered");
    expect(sparse).toContain("Sources cited by the report: not recorded");
    expect(sparse).toContain("Not recorded in this version: efficiency");
    expect(textOf(scorecard({ citedByReport: 3 }))).not.toContain("Tokens per cited source");
    const funnelOnly = (fields: object) =>
      textOf(
        scorecard({
          funnel: [
            row({ admitted: null, found: null, dropped: null, readPercent: null, ...fields }),
          ],
          total: row({
            title: "Total",
            admitted: null,
            found: null,
            dropped: null,
            readPercent: null,
            ...fields,
          }),
        }),
      );
    for (const only of [
      { opened: 2, unread: null },
      { opened: null, unread: 1 },
    ]) {
      expect(funnelOnly(only)).toContain("Pricing");
      expect(funnelOnly(only)).not.toContain("source funnel");
    }
    expect(funnelOnly({ opened: null, unread: null })).toContain("source funnel");
    expect(sparse).not.toContain("Shallow branches");
    expect(sparse).not.toContain("citation integrity");
    expect(sparse).not.toContain("statement coverage");
    expect(warnings(scorecard())).toEqual([]);
    expect(
      warnings(scorecard({ funnel: [row({ readPercent: 39, dropped: 1, unread: 1 })] })).map(
        plainText,
      ),
    ).toEqual(["1", "39%", "1"]);

    const full = textOf(
      scorecard({
        citedByReport: 3,
        integrity: {
          unavailableCitations: null,
          removedCitations: 2,
          uncitedFindings: 0,
          uncitedBranches: 1,
        },
        statementCoveragePercent: 40,
        citationsPer100Words: null,
        verification: {
          supported: 1,
          conflicted: 0,
          unsupported: 0,
          unresolved: 0,
          uncoveredObjectives: 2,
          coveredObjectives: 4,
        },
        efficiency: { tokensPerCitedSource: 1500, shallowBranches: ["b-1", "b-2"] },
      }),
    );

    expect(full).toContain("Citations removed from the report2");
    expect(full).not.toContain("Unavailable citations");
    expect(full).toContain("Branches without cited sources1");
    expect(full).toContain("Sources cited by the report: 3");
    expect(full).toContain("Sentences with a citation40%");
    expect(full).not.toContain("Citations per 100 words");
    expect(full).toContain("Objectives covered4");
    expect(full).toContain("Tokens per cited source1.5k");
    expect(full).toContain("Shallow branchesb-1, b-2");
    expect(full).not.toContain("Not recorded");
    expect(textOf(scorecard({ citedByReport: 0 }))).toContain(
      "Tokens per cited sourceno cited sources",
    );
  });

  it("draws the card for any one recorded figure and none when nothing was recorded", () => {
    const bare = scorecard({
      funnel: [],
      integrity: {
        unavailableCitations: null,
        removedCitations: null,
        uncitedFindings: 0,
        uncitedBranches: 0,
      },
      citationsPer100Words: null,
      verification: null,
    });

    expect(qualityNode(bare)).toBeNull();
    for (const recorded of [
      { citedByReport: 0 },
      { statementCoveragePercent: 0 },
      { integrity: { ...bare.integrity, unavailableCitations: 0 } },
      { verification: scorecard().verification },
    ]) {
      expect(qualityNode({ ...bare, ...recorded }), JSON.stringify(recorded)).not.toBeNull();
    }
  });
});
