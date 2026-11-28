import { attentionItems } from "@apps/obsidian/ui/diagnostics/report/attention";
import { qualityScorecard } from "@apps/obsidian/ui/diagnostics/report/quality";
import { reportSections } from "@apps/obsidian/ui/diagnostics/view/sectionList";
import { buildDiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/build";
import {
  answerStats,
  branchTrace,
  gatherWork,
  minimalDiagnostics,
  qualityReport,
} from "../support/diagnosticReport";

const counts = { sourcesFound: 12, sourcesCited: 4, documentsOpened: 6, removedCitations: 2 };
const verification = {
  supported: 8,
  conflicted: 0,
  unsupported: 0,
  unresolved: 0,
  uncoveredObjectives: 0,
};

function codes(report: Parameters<typeof attentionItems>[0]): string[] {
  return attentionItems(report).map((item) => item.code);
}

describe("quality scorecard funnel", () => {
  it("adds admitted and dropped per gather branch, falls back to the child evidence count, rounds the read share and guards a zero denominator", () => {
    const report = qualityReport({
      works: [
        gatherWork("b-1", [{ fetches: 3 }, { fetches: 1 }], { citationTokens: 3 }),
        gatherWork("b-2", [{ fetches: 2, childEvidence: 3 }], { citationTokens: 0 }),
        gatherWork("b-3", [{ fetches: 0 }], { unreadSources: 2, citationTokens: 1 }),
        gatherWork("b-4", [], { attempts: 0 }),
        gatherWork("b-5", [{ fetches: 9 }], { kind: "follow-up" }),
      ],
      traces: [
        {
          ...branchTrace(
            "b-1",
            { admittedEvidence: 5, droppedEvidence: 2 },
            { admittedEvidence: 3 },
          ),
          sessionId: "renamed",
        },
        branchTrace("b-2", { evidenceCount: 7 }),
        { ...branchTrace("b-3", { admittedEvidence: 0, droppedEvidence: 5 }), branchId: undefined },
      ],
    });

    const { funnel, total } = qualityScorecard(report)!;

    expect(funnel).toEqual([
      {
        branchId: "b-1",
        title: "b-1",
        found: 10,
        admitted: 8,
        dropped: 2,
        opened: 4,
        citedByFinding: 3,
        unread: null,
        readPercent: 50,
      },
      {
        branchId: "b-2",
        title: "b-2",
        found: null,
        admitted: 3,
        dropped: null,
        opened: 2,
        citedByFinding: 0,
        unread: null,
        readPercent: 67,
      },
      {
        branchId: "b-3",
        title: "b-3",
        found: 5,
        admitted: 0,
        dropped: 5,
        opened: 0,
        citedByFinding: 1,
        unread: 2,
        readPercent: null,
      },
    ]);
    expect(total).toEqual({
      branchId: "",
      title: "Total",
      found: 18,
      admitted: 11,
      dropped: 7,
      opened: 6,
      citedByFinding: 4,
      unread: 2,
      readPercent: 55,
    });
  });
});

describe("quality scorecard figures", () => {
  it("sums unavailable citations over every trace and counts uncited findings of every work kind and the report's own uncited branches", () => {
    const report = qualityReport({
      works: [
        gatherWork("b-1", [{}], { findingChars: 5, citationTokens: 0 }),
        gatherWork("b-2", [{}], { kind: "follow-up", findingChars: 5, citationTokens: 0 }),
        gatherWork("b-3", [{}], { findingChars: 0, citationTokens: 0 }),
        gatherWork("b-4", [{}], { findingChars: 5, citationTokens: 2 }),
      ],
      traces: [
        branchTrace("b-1", { unavailableCitations: 4 }, { unavailableCitations: 1 }),
        { ...branchTrace("b-9", { unavailableCitations: 3 }), branchId: undefined },
        branchTrace("b-4", { evidenceCount: 1 }),
      ],
      quality: {
        report: {
          ...counts,
          uncitedBranches: [
            { branchId: "b-1", title: "One" },
            { branchId: "b-2", title: "Two" },
          ],
        },
        verification: null,
      },
    });

    expect(qualityScorecard(report)!.integrity).toEqual({
      unavailableCitations: 8,
      removedCitations: 2,
      uncitedFindings: 2,
      uncitedBranches: 2,
    });
    expect(
      qualityScorecard(qualityReport({ works: [gatherWork("b-1", [{}])] }))!.integrity,
    ).toEqual({
      unavailableCitations: null,
      removedCitations: null,
      uncitedFindings: 0,
      uncitedBranches: 0,
    });
  });

  it("lists only branches below a quarter of their searches that opened at most one page", () => {
    const run = (searches: number, fetches: number | undefined) => ({
      searches,
      allocatedSearches: 20,
      ...(fetches === undefined ? {} : { fetches }),
    });
    const report = qualityReport({
      works: [
        gatherWork("shallow", [run(4, 1)]),
        gatherWork("at-share", [run(5, 0)]),
        gatherWork("opened-two", [run(4, 2)]),
        gatherWork("unknown-opened", [run(4, undefined)]),
        gatherWork("split", [run(1, 0), run(2, 1)]),
      ],
    });

    expect(qualityScorecard(report)!.efficiency.shallowBranches).toEqual(["shallow", "split"]);
    expect(
      attentionItems(report).map((item) => [item.severity, item.code, item.title, item.anchor]),
    ).toEqual([
      ["info", "branch-shallow", "Shallow branch: shallow", "dr-branches"],
      ["info", "branch-shallow", "Shallow branch: split", "dr-branches"],
    ]);
  });

  it("reads statement coverage, verification and tokens per cited source and leaves each null without its source", () => {
    const full = qualityReport({
      works: [gatherWork("b-1", [{}])],
      answer: answerStats(62.5, 3.25),
      usage: { inputTokens: 900, outputTokens: 101, requests: 2, limitedRequests: 0 },
      quality: {
        report: { ...counts, sourcesCited: 3, uncitedBranches: [] },
        verification: { ...verification, supported: 1, uncoveredObjectives: 2 },
      },
    });
    const bare = qualityScorecard(qualityReport({ works: [gatherWork("b-1", [{}])] }))!;

    const scorecard = qualityScorecard(full)!;

    expect(scorecard.citedByReport).toBe(3);
    expect([scorecard.statementCoveragePercent, scorecard.citationsPer100Words]).toEqual([
      62.5, 3.25,
    ]);
    expect(scorecard.verification).toEqual({
      ...verification,
      supported: 1,
      uncoveredObjectives: 2,
    });
    expect(scorecard.efficiency.tokensPerCitedSource).toBe(334);
    expect(bare.citedByReport).toBeNull();
    expect([bare.statementCoveragePercent, bare.citationsPer100Words, bare.verification]).toEqual([
      null,
      null,
      null,
    ]);
    expect(bare.efficiency.tokensPerCitedSource).toBeNull();
    const noCited = qualityReport({
      usage: { inputTokens: 900, outputTokens: 101, requests: 2, limitedRequests: 0 },
      quality: { report: { ...counts, sourcesCited: 0, uncitedBranches: [] }, verification: null },
    });
    expect(qualityScorecard(noCited)!.efficiency.tokensPerCitedSource).toBeNull();
    expect(qualityScorecard(buildDiagnosticReportV3(minimalDiagnostics()))).toBeNull();
  });
});

describe("quality attention rules", () => {
  it("reports unavailable citations with the branch that lost most and nothing without a loss", () => {
    const report = qualityReport({
      traces: [
        branchTrace("b-1", { unavailableCitations: 2 }),
        branchTrace("b-2", { unavailableCitations: 5 }),
        branchTrace("b-3", { unavailableCitations: 0 }),
      ],
    });
    const none = qualityReport({ traces: [branchTrace("b-1", { unavailableCitations: 0 })] });

    expect(
      attentionItems(report).map((item) => [
        item.severity,
        item.code,
        item.title,
        item.detail,
        item.anchor,
      ]),
    ).toEqual([
      [
        "warning",
        "citations-unavailable",
        "7 citations unavailable",
        "Most in b-2 (5).",
        "dr-quality",
      ],
    ]);
    expect(codes(none)).toEqual([]);
  });

  it("warns about a low read share only from five admitted sources and below forty percent", () => {
    const funnel = (admitted: number, opened: number) =>
      qualityReport({
        works: [gatherWork("b-1", [{ fetches: opened }])],
        traces: [branchTrace("b-1", { admittedEvidence: admitted })],
      });

    expect(
      [funnel(100, 39), funnel(100, 40), funnel(5, 0), funnel(4, 0), funnel(0, 0)].map(codes),
    ).toEqual([["low-read-percent"], [], ["low-read-percent"], [], []]);
    expect(attentionItems(funnel(100, 39))[0]).toMatchObject({
      severity: "warning",
      detail: "39 of 100 admitted sources opened (39%, below 40%).",
      anchor: "dr-quality",
    });
  });

  it("reports unsupported, conflicted and uncovered claims separately and nothing for a clean verification", () => {
    const withVerification = (counts: typeof verification) =>
      qualityReport({
        quality: { report: null, verification: counts },
      });

    expect(
      attentionItems(
        withVerification({
          supported: 5,
          conflicted: 2,
          unsupported: 1,
          unresolved: 3,
          uncoveredObjectives: 4,
        }),
      ).map((item) => [item.severity, item.code, item.detail, item.anchor]),
    ).toEqual([
      ["warning", "claims-unsupported", "1 unsupported, 3 unresolved.", "dr-quality"],
      ["warning", "claims-conflicted", "2 claims conflict between sources.", "dr-quality"],
      ["warning", "objectives-uncovered", "4 objectives have no supported finding.", "dr-quality"],
    ]);
    expect(codes(withVerification(verification))).toEqual([]);
    expect(codes(withVerification({ ...verification, unresolved: 1 }))).toEqual([
      "claims-unsupported",
    ]);
  });

  it("reports the stages whose requests hit the output limit at the stage table", () => {
    const stage = (name: string, limitedRequests?: number) => ({
      stage: name,
      inputTokens: 1,
      outputTokens: 1,
      ...(limitedRequests === undefined ? {} : { limitedRequests }),
    });
    const report = qualityReport({
      stages: [stage("gather", 0), stage("writing", 2), stage("verify"), stage("plan", 1)],
    });

    expect(attentionItems(report)).toEqual([
      {
        severity: "warning",
        code: "stage-output-limited",
        title: "Model output was cut at its limit",
        detail: "writing (2), plan (1)",
        anchor: "dr-stages",
      },
    ]);
    expect(codes(qualityReport({ stages: [stage("gather", 0)] }))).toEqual([]);
  });

  it("points every quality item at a section that is drawn for the same report", () => {
    const report = qualityReport({
      works: [
        gatherWork("b-1", [{ searches: 1, allocatedSearches: 20, fetches: 0, childEvidence: 9 }]),
      ],
      traces: [branchTrace("b-1", { unavailableCitations: 2 })],
      stages: [{ stage: "writing", inputTokens: 1, outputTokens: 1, limitedRequests: 1 }],
      quality: {
        report: { ...counts, uncitedBranches: [] },
        verification: { ...verification, conflicted: 1 },
      },
    });

    const items = attentionItems(report);
    const drawn = reportSections(report)
      .filter((section) => section.node !== null)
      .map((section) => section.id);

    expect(items.map((item) => item.code)).toEqual([
      "citations-unavailable",
      "low-read-percent",
      "claims-conflicted",
      "stage-output-limited",
      "branch-shallow",
    ]);
    for (const item of items) expect(drawn, item.code).toContain(item.anchor);
  });
});
