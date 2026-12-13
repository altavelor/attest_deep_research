import { describe, expect, it } from "vitest";

import {
  MAX_REMARK_TEXT_CHARS,
  MAX_REPORT_REMARKS,
  REPORT_REVIEW_LIMITS,
  applyReportReviewChoice,
  parseReportRemarks,
  parseReportReviewChoice,
  reportReviewDue,
  repeatedFigures,
  sectionSignals,
  type ResearchPreset,
  type ResearchReportReview,
  type ResearchState,
} from "@core/research/deepResearch";
import { proposingResearch, storedResearch } from "../support/deepResearch";

const SECTIONS = ["## One\nAlpha  beta\ngamma.\n\n", "## Two\nDelta.\n"];
const research = { section: 2, problem: "Weak.", needs: "research", title: "T", task: "Do it." };

function parse(remarks: unknown[], text: (json: string) => string = (json) => json) {
  let count = 0;
  return parseReportRemarks(text(JSON.stringify({ remarks })), SECTIONS, (prefix) => {
    count += 1;
    return `${prefix}-${count}`;
  });
}

describe("parseReportRemarks", () => {
  it("separates a failed review from a report with nothing to fix", () => {
    expect(parse([], (json) => `Here you go:\n${json}\nDone.`)).toEqual([]);
    expect(parseReportRemarks("No problems found.", SECTIONS, () => "id")).toBeNull();
    expect(parseReportRemarks('{"remarks": "none"}', SECTIONS, () => "id")).toBeNull();
  });

  it("drops entries outside the sections or without a problem, keeping the order of the rest", () => {
    const remarks = parse([
      { section: 0, problem: "Below." },
      { section: 3, problem: "Above." },
      { section: 1.5, problem: "Fraction." },
      { section: "1", problem: "Text." },
      { section: 1, problem: " \u0007 " },
      { section: 1, problem: 4 },
      "text",
      { section: 2, problem: "Kept." },
      { section: 1, problem: "Also kept." },
    ]);

    expect(remarks?.map((remark) => [remark.remarkId, remark.section, remark.problem])).toEqual([
      ["remark-1", 2, "Kept."],
      ["remark-2", 1, "Also kept."],
    ]);
  });

  it("keeps a quote only when its section holds it, ignoring runs of whitespace", () => {
    const remarks = parse([
      { section: 1, problem: "P", quote: "Alpha beta gamma." },
      { section: 1, problem: "P", quote: "Alpha\n\n beta gamma." },
      { section: 2, problem: "P", quote: "Alpha" },
      { section: 1, problem: "P", quote: 7 },
    ]);

    expect(remarks?.map((remark) => remark.quote)).toEqual([
      "Alpha beta gamma.",
      "Alpha beta gamma.",
      null,
      null,
    ]);
  });

  it("turns a research remark without a title or a task into a rewrite", () => {
    const remarks = parse([
      research,
      { ...research, task: " " },
      { ...research, title: undefined },
      { ...research, needs: "other" },
      { section: 1, problem: "P" },
    ]);

    expect(remarks?.map((remark) => remark.needs)).toEqual([
      "research",
      "rewrite",
      "rewrite",
      "rewrite",
      "rewrite",
    ]);
    expect(remarks?.[4]).toMatchObject({ title: "", task: "", quote: null });
  });

  it("removes control and bidirectional characters from the texts and the quote", () => {
    const hidden = "\u200b\u200f\u202a\u202e\u2066\u2069\u0007";
    const [remark] = parse([
      { ...research, section: 1, problem: `x${hidden}y`, quote: `Al${hidden}pha` },
    ])!;

    expect(remark).toMatchObject({ problem: "xy", quote: "Alpha" });
  });

  it("stores a quote over the bound cut to it when the section holds it whole", () => {
    const long = `${"a".repeat(MAX_REMARK_TEXT_CHARS)}${"b".repeat(100)}`;
    const reply = JSON.stringify({ remarks: [{ section: 1, problem: "P", quote: long }] });

    const [remark] = parseReportRemarks(reply, [`## One\n${long}\n`], () => "id")!;

    expect(remark!.quote).toBe("a".repeat(MAX_REMARK_TEXT_CHARS));
  });

  it("bounds the texts of a remark and keeps six remarks", () => {
    const long = `${"a".repeat(MAX_REMARK_TEXT_CHARS)}tail`;
    const [bounded] = parse([{ ...research, problem: long, task: long, title: "t".repeat(300) }])!;
    const remarks = parse(Array.from({ length: MAX_REPORT_REMARKS + 1 }, () => research));

    expect(bounded!.problem).toHaveLength(MAX_REMARK_TEXT_CHARS);
    expect(bounded!.task).toHaveLength(MAX_REMARK_TEXT_CHARS);
    expect(bounded!.title).toHaveLength(200);
    expect(remarks).toHaveLength(MAX_REPORT_REMARKS);
    expect(remarks?.at(-1)?.remarkId).toBe(`remark-${MAX_REPORT_REMARKS}`);
  });
});

describe("reportReviewDue", () => {
  const review = (rounds: number, done = false): ResearchReportReview => ({
    draft: "d",
    concise: false,
    cut: false,
    rounds: Array.from({ length: rounds }, () => ({ remarks: [], revised: true })),
    done,
  });

  it("is due until the preset's rounds or the review itself are done", () => {
    const due = (preset: ResearchPreset, rounds: number, done?: boolean) =>
      reportReviewDue(preset, review(rounds, done));

    expect([due("balanced", 1), due("balanced", 2), due("balanced", 1, true)]).toEqual([
      true,
      false,
      false,
    ]);
    expect([due("thorough", 3), due("thorough", 4)]).toEqual([true, false]);
    expect(due("conservative", 0)).toBe(false);
    expect(Object.values(REPORT_REVIEW_LIMITS).map((limit) => limit.fixBranches)).toEqual([
      0, 3, 3,
    ]);
  });
});

describe("sectionSignals", () => {
  it("counts each token once, lists only unopened ones and at most eight", () => {
    const token = (index: number) => `source-${index}:revision-1`;
    const many = Array.from({ length: 10 }, (_, index) => `[${token(index)}]`).join(" ");
    const sections = [
      `## A\n[${token(1)}] and again [${token(1)}] [source-1] [${token(2)}]\n`,
      many,
    ];
    const signals = sectionSignals(
      sections,
      new Set([token(2), token(3), ...Array.from({ length: 10 }, (_, index) => token(index))]),
    );

    expect(signals[0]).toEqual({ section: 1, cited: 2, unopened: [token(1), token(2)] });
    expect(signals[1]!.cited).toBe(10);
    expect(signals[1]!.unopened).toEqual(Array.from({ length: 8 }, (_, index) => token(index)));
    expect(sectionSignals(["## A\n[source-1:revision-1]\n"], new Set())[0]!.unopened).toEqual([]);

    const citationIds = [token(1), token(2), "web:other"];
    const fenced = `## B\n[${token(1)}]\n\n\`\`\`attest-chart\n${JSON.stringify({ citationIds })}\n\`\`\`\n`;
    expect(sectionSignals([fenced], new Set([token(2)]))[0]).toEqual({
      section: 1,
      cited: 2,
      unopened: [token(2)],
    });
  });
});

describe("repeatedFigures", () => {
  it("lists up to five percentages and long numbers that three sections state, never dates or years", () => {
    const shared =
      "12%, 7 %, 14 pallets, 2026, 01.02.2026, 1.12.2026, 45,5\u00a0%, 6 300, 150, 250";
    const sections = [
      `## A\n80%, ${shared}.`,
      "## B\nNothing.",
      `## C\n80%, ${shared}.`,
      `## D\n${shared}.`,
    ];
    const figures = ["12%", "7%", "45.5%", "6300", "150"];

    expect(repeatedFigures(sections)).toEqual([1, 3, 4].map((section) => ({ section, figures })));
  });
});

describe("report review choice", () => {
  const now = "2026-05-16T00:00:00.000Z";
  const choose = (state: ResearchState, ...items: string[]): ResearchState => {
    const applied = applyReportReviewChoice(state, { items }, now);
    if (!applied.ok) throw new Error(applied.message);
    return storedResearch(applied.state).commits[0]!;
  };

  it("adds the chosen fixes as branches of the round and declines the round on an empty choice", () => {
    const state = proposingResearch();
    const { remarks } = state.reportReview!.rounds[0]!;

    const chosen = choose(state, "branch-fix-2");

    expect(chosen).toMatchObject({ revision: state.revision + 1, pending: null, updatedAt: now });
    expect(chosen.plan!.revision).toBe(state.plan!.revision + 1);
    expect(chosen.plan!.branches.map((branch) => [branch.branchId, branch.reviewRound])).toEqual([
      ["branch-1", undefined],
      ["branch-fix-2", 1],
    ]);
    expect(chosen.executions.at(-1)).toMatchObject({ branchId: "branch-fix-2", state: "pending" });
    expect(chosen.reportReview!.rounds).toStrictEqual([
      { remarks, revised: false, branches: ["branch-fix-2"] },
    ]);

    const declined = choose(state);

    expect(declined).toMatchObject({ revision: state.revision + 1, pending: null });
    expect(declined.plan).toEqual(state.plan);
    expect(declined.executions).toEqual(state.executions);
    expect(declined.reportReview!.rounds).toStrictEqual([
      { remarks, revised: false, declined: true },
    ]);
  });

  it("refuses a malformed choice, a fix that was not offered and a choice with nothing offered", () => {
    const malformed = [null, "branch-fix-1", {}, { items: "branch-fix-1" }, { items: ["a b"] }];
    expect(malformed.map(parseReportReviewChoice)).toEqual(malformed.map(() => null));
    expect(parseReportReviewChoice({ items: ["branch-fix-1"], more: 1 })).toStrictEqual({
      items: ["branch-fix-1"],
    });
    const state = proposingResearch();
    const rows: [ResearchState, string[]][] = [
      [state, ["branch-fix-1", "branch-1"]],
      [choose(state), []],
      [{ ...state, reportReview: null }, []],
    ];
    for (const [offered, items] of rows) {
      expect(applyReportReviewChoice(offered, { items }, now)).toEqual({
        ok: false,
        code: "research-invalid-decision",
        message: "The decision names a fix the review does not offer.",
      });
    }
  });
});
