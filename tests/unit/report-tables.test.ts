import { branchRows, stageRows, timelineRows } from "@apps/obsidian/ui/diagnostics/report/rows";
import { branchTableNode, stageTableNode } from "@apps/obsidian/ui/diagnostics/view/branches";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { timelineNode } from "@apps/obsidian/ui/diagnostics/view/timeline";
import { findAll, plainText, rowTexts } from "../support/reportTree";
import {
  researchReport,
  researchWork,
  sessionTrace,
  twoBranchReport,
} from "../support/diagnosticReport";

const labels = (node: Parameters<typeof findAll>[0]) =>
  findAll(
    node,
    (element) =>
      element.tag === "div" &&
      element.children.length === 2 &&
      findAll(element, (inner) => inner.tag === "dt").length === 1,
  ).map((fact) => fact.children.map(plainText));

const headers = (node: Parameters<typeof findAll>[0]) =>
  findAll(node, (element) => element.tag === "th").map(plainText);

describe("branch table", () => {
  it("shows one block per work with session, time, tool mix, issues and dependencies", () => {
    const rows = branchRows(twoBranchReport(true)).map((row, index) =>
      index === 0 ? { ...row, opened: 3, sources: 20 } : row,
    );

    const node = branchTableNode(rows);

    const [first, second] = findAll(node, (element) => element.cls === "dr-branch");
    expect(labels(first)).toEqual([
      ["Runner", "sub-agent"],
      ["Session", "s-1"],
      ["Attempts", "1"],
      ["Start (UTC)", "00:00:00"],
      ["Duration", "10.0 s"],
      ["Rounds", "1"],
      ["Searches", "1"],
      ["Pages opened", "3"],
      ["Sources found", "20"],
      ["Finding", "10 chars · 1 cites"],
    ]);
    expect(plainText(findAll(first, (element) => element.cls === "dr-branch-head")[0])).toBe(
      "Pricinggathercompleted",
    );
    expect(plainText(first)).toContain("b-1 · w-1 · webOnly · required");
    expect(
      findAll(first, (element) => element.cls === "dr-tag").map((tool) => plainText(tool)),
    ).toEqual(["search_web 2"]);
    expect(labels(second).at(-1)).toEqual(["Depends on", "b-1"]);
    expect(
      plainText(findAll(second, (element) => element.cls?.includes("dr-callout") ?? false)[0]),
    ).toBe("timeout <b>out of searches");
    expect(emitHtml(node ? [node] : [])).toContain("dr-badge-danger");
  });

  it("shows ten rows, folds the rest and counts the works left out of the diagnostics", () => {
    const works = (count: number) =>
      Array.from({ length: count }, (_, index) => researchWork({ workId: `w-${index + 1}` }));
    const table = (count: number, omitted: number) =>
      branchTableNode(branchRows(researchReport({ works: works(count) })), omitted);

    const eleven = table(11, 1);
    const ten = table(10, 0);

    expect(
      findAll(eleven, (element) => element.tag === "details" && element.cls === "dr-more"),
    ).toHaveLength(1);
    expect(plainText(eleven!)).toContain("Show 1 more");
    expect(plainText(eleven!)).toContain("1 more works omitted");
    expect(findAll(ten, (element) => element.cls === "dr-more")).toHaveLength(0);
    expect(plainText(ten!)).not.toContain("more");
  });

  it("drops the columns nothing fills and says the times and the sub-agent traces were not recorded only where they should exist", () => {
    const ran = branchTableNode(branchRows(twoBranchReport(false)));
    const idle = branchTableNode(
      branchRows(researchReport({ works: [researchWork({ attempts: 0 })] })),
    );
    const timed = branchTableNode(branchRows(twoBranchReport(true)), 0, [sessionTrace("s-1")]);

    const names = (node: Parameters<typeof findAll>[0]) => labels(node).map(([name]) => name);
    expect(names(ran)).not.toEqual(expect.arrayContaining(["Start (UTC)"]));
    expect(names(ran)).not.toContain("Duration");
    expect(names(ran)).not.toContain("Depends on");
    expect(findAll(idle, (element) => element.cls?.includes("dr-callout") ?? false)).toHaveLength(
      0,
    );
    expect(plainText(ran!)).toContain("Not recorded in this version: branch times");
    expect(plainText(ran!).split("sub-agent traces")).toHaveLength(2);
    expect(plainText(idle!)).not.toContain("Not recorded");
    expect(plainText(timed!)).not.toContain("Not recorded");
    expect(branchTableNode([])).toBeNull();
  });
});

describe("branch table traces", () => {
  it("draws a session trace once below the first row naming it, also beyond the first ten rows, and leaves the unmatched ones out", () => {
    const [first, second] = branchRows(twoBranchReport(true));
    const rows = Array.from({ length: 11 }, (_, index) => ({
      ...(index === 0 ? first : second),
      workId: `w-${index + 1}`,
      ...(index === 1 ? { sessionId: first.sessionId } : {}),
      ...(index === 10 ? { sessionId: "s-11" } : {}),
    }));

    const node = branchTableNode(rows, 0, [
      sessionTrace("s-1"),
      sessionTrace("s-11"),
      sessionTrace("s-9"),
    ]);

    const traces = findAll(node, (element) => element.cls === "dr-trace");
    expect(traces).toHaveLength(2);
    expect(plainText(traces[0])).toContain("Task s-1");
    expect(plainText(traces[0])).not.toContain("Task s-11");
    const folded = findAll(node, (element) => element.cls === "dr-more");
    expect(plainText(folded[0])).toContain("Task s-11");
    expect(plainText(node!)).not.toContain("Task s-9");
  });
});

describe("stage table", () => {
  it("highlights output-limited stages above zero and lists requests only when recorded", () => {
    const report = twoBranchReport(true);
    const rows = stageRows(report);
    rows[1].requests = 2;
    rows[1].limitedRequests = 0;

    const node = stageTableNode(rows);

    expect(headers(node)).toEqual([
      "Stage",
      "Start (UTC)",
      "Duration",
      "Input",
      "Output",
      "Requests",
      "Output-limited",
    ]);
    expect(findAll(node, (element) => element.cls === "dr-cell-warning").map(plainText)).toEqual([
      "1",
    ]);
    expect(rowTexts(node)[2].slice(-2)).toEqual(["2", "0"]);
    expect(plainText(node!)).not.toContain("Not recorded");
    expect(headers(node)).not.toContain("Extraction");
    rows[1].extractionRequests = 33;
    rows[1].limitedExtractionRequests = 2;
    rows.push({ ...rows[1], limitedExtractionRequests: undefined });
    const withExtraction = stageTableNode(rows);
    expect(headers(withExtraction).slice(-1)).toEqual(["Extraction"]);
    expect(
      rowTexts(withExtraction)
        .slice(1)
        .map((row) => row.at(-1)),
    ).toEqual(["—", "33 / 2", "33 / 0"]);
    expect(stageTableNode([])).toBeNull();
  });
});

describe("timeline", () => {
  it("lays each bar on the 50-column grid with colspans, drops zero-width gaps and carries no style", () => {
    const model = timelineRows(twoBranchReport(true));

    const node = timelineNode(model);

    const bodyRows = findAll(node, (element) => element.tag === "tbody").flatMap((body) =>
      body.children.map((row) =>
        findAll(row, (element) => element.tag === "td").map((cell) => [
          cell.cls,
          cell.attrs?.colspan,
        ]),
      ),
    );
    expect(headers(node)).toEqual([
      ...["", "+0 ms", "+6.0 s", "+12.0 s", "+18.0 s", "+24.0 s"],
      ...["gather", "Pricing", "Limits", "writing"],
    ]);
    expect(bodyRows).toEqual([
      [
        ["dr-timeline-bar dr-bar-stage", "34"],
        ["dr-timeline-gap", "16"],
      ],
      [
        ["dr-timeline-bar dr-bar-gather", "17"],
        ["dr-timeline-gap", "33"],
      ],
      [
        ["dr-timeline-gap", "16"],
        ["dr-timeline-bar dr-bar-gather dr-bar-failed", "17"],
        ["dr-timeline-gap", "17"],
      ],
      [
        ["dr-timeline-gap", "33"],
        ["dr-timeline-bar dr-bar-stage", "17"],
      ],
    ]);
    const bars = findAll(node, (element) => element.cls?.includes("dr-timeline-bar") ?? false);
    expect(bars[2].attrs?.title).toBe("Limits · 10.0 s · failed");
    expect(bars[0].attrs?.title).toBe("gather · 20.0 s · 1.0k tokens");
    expect(emitHtml(node ? [node] : [])).not.toContain("style");
    expect(plainText(node!)).toContain("Total span 30.0 s");
    expect(timelineNode({ columns: 50, rows: [], totalMs: 0 })).toBeNull();
  });
});
