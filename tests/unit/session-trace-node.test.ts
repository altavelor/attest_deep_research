import { sessionTraceNode } from "@apps/obsidian/ui/diagnostics/view/sessionTrace";
import { ReportNode } from "@apps/obsidian/ui/diagnostics/view/tree";
import { findAll, plainText, rowTexts } from "../support/reportTree";
import { sessionTrace, traceStep } from "../support/diagnosticReport";

const isOpen = (node: ReportNode) =>
  (node as { attrs?: Record<string, string> }).attrs?.open === "";

describe("sessionTraceNode", () => {
  it("summarises steps, requests, tokens and failures and collapses repeated calls but not failed ones", () => {
    const search = traceStep({ durationMs: 100 });
    const failed = traceStep({ name: "fetch_web_page", status: "failed", failureCode: "timeout" });
    const trace = sessionTrace(
      "s-1",
      [
        { kind: "request", inputTokens: 1200, outputTokens: 300 },
        { kind: "request", inputTokens: 300, outputTokens: 40 },
        search,
        search,
        search,
        { ...search, status: "pending" },
        { ...search, status: "pending", name: "fetch_web_page" },
        { ...search, status: "pending", name: "fetch_web_page", round: 2 },
        failed,
        failed,
        { kind: "tool", message: "evicted" },
        { kind: "tool", message: "evicted" },
        { kind: "tool", message: "evicted" },
        { kind: "phase", message: "writing" },
      ],
      {
        admittedEvidence: 3,
        unavailableCitations: 1,
        droppedEvidence: 22,
        droppedLabels: ["gone-1", "gone-2"],
        terminalReason: "cap",
        omittedSteps: 5,
      },
    );

    const node = sessionTraceNode({ ...trace, omittedRuns: 2 });

    expect(plainText(findAll(node, (element) => element.tag === "summary")[0])).toBe(
      "14 steps · 2 requests · 1.5k / 340 tokens · 2 failed",
    );
    const [, ...rows] = rowTexts(node);
    expect(rows.map((row) => row.slice(0, 5))).toEqual([
      ["request", "—", "—", "—", "1.2k / 300"],
      ["request", "—", "—", "—", "300 / 40"],
      ["search_web ×3", "1", "complete", "300 ms", "—"],
      ["search_web", "1", "pending", "100 ms", "—"],
      ["fetch_web_page", "1", "pending", "100 ms", "—"],
      ["fetch_web_page", "2", "pending", "100 ms", "—"],
      ["fetch_web_page", "1", "failed", "—", "—"],
      ["fetch_web_page", "1", "failed", "—", "—"],
      ...Array(3).fill(["tool", "—", "—", "—", "—"]),
      ["phase", "—", "—", "—", "—"],
    ]);
    expect(rows.slice(8, 11).map((row) => row[5])).toEqual(["evicted", "evicted", "evicted"]);
    expect(rows[2][5]).toBe("—");
    expect(rows[6][5]).toBe("Searchtimeout");
    const text = plainText(node);
    expect(text).toContain(
      "Run r-1 · attempt 1 · completed · 2.0 s · — / — tokens · 1 requests · 2 evidence · 3 admitted · 1 unavailable citations · 22 dropped · ended: cap",
    );
    expect(text).toContain("2 earlier runs omitted");
    expect(text).toContain("5 more steps omitted");
    const labels = findAll(node, (element) => element.tag === "details" && element !== node)[0];
    expect(plainText(labels)).toBe("Dropped evidence labels (2 of 22)gone-1, gone-2");
    expect(isOpen(labels)).toBe(false);
    const clean = sessionTrace("s-2", [], { droppedEvidence: 0 });
    expect(plainText(sessionTraceNode(clean))).not.toContain("dropped");
  });

  it("opens a trace with a failed step or a failed run and closes a clean one", () => {
    const failedStep = sessionTrace("s-1", [traceStep({ status: "failed" })]);
    const failedRun = sessionTrace("s-2", [traceStep()], { status: "failed" });
    const clean = sessionTrace("s-3", [traceStep({ status: "pending" })]);

    expect([failedStep, failedRun, clean].map((trace) => isOpen(sessionTraceNode(trace)))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("shows the stop reason of a request and marks a cut or failed one", () => {
    const node = sessionTraceNode(
      sessionTrace("s-1", [
        { kind: "request", stopReason: "tool_calls" },
        { kind: "request", stopReason: "length" },
      ]),
    );

    const cells = findAll(
      node,
      (element) => element.tag === "td" && plainText(element).includes("stop:"),
    );
    expect(cells.map(plainText)).toEqual(["stop: tool_calls", "stop: length"]);
    expect(findAll(node, (element) => element.cls === "dr-cell-warning").map(plainText)).toEqual([
      "stop: length",
    ]);
  });
});
