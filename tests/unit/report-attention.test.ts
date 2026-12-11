import { attentionItems } from "@apps/obsidian/ui/diagnostics/report/attention";
import { headerMetrics } from "@apps/obsidian/ui/diagnostics/report/headerMetrics";
import { RunFlow } from "@apps/obsidian/ui/diagnostics/report/types";
import { sessionTrace, traceStep } from "../support/diagnosticReport";

type Overrides = Record<string, unknown>;

function work(overrides: Overrides = {}): Overrides {
  return {
    workId: "w-1",
    kind: "gather",
    branchId: "b-1",
    runner: "main",
    state: "completed",
    terminalReason: null,
    attempts: 1,
    findingChars: 0,
    citationTokens: 0,
    partial: false,
    runs: [],
    ...overrides,
  };
}

function research(overrides: Overrides = {}): Overrides {
  return {
    phaseAfter: "synthesizing",
    terminalReason: null,
    summaryFailure: null,
    budget: null,
    works: [],
    omittedWorks: 0,
    hypotheses: [],
    cycleDecisions: [],
    ...overrides,
  };
}

function report(overrides: Overrides = {}): RunFlow {
  return {
    findings: { findings: [] },
    deepResearch: null,
    ...overrides,
  } as unknown as RunFlow;
}

function withResearch(overrides: Overrides): RunFlow {
  return report({ deepResearch: research(overrides) });
}

const finding = (severity: string, code: string) => ({
  severity,
  code,
  title: code,
  detail: `detail of ${code}`,
  affectedSection: "request",
  evidence: {},
});

describe("attention items", () => {
  const rows: [string, RunFlow, [string, string, string][]][] = [
    [
      "a recorded finding",
      report({ findings: { findings: [finding("warning", "all-chunks-dropped")] } }),
      [["all-chunks-dropped", "warning", "detail of all-chunks-dropped"]],
    ],
    [
      "a failed branch",
      withResearch({ works: [work({ state: "failed", terminalReason: "limit hit" })] }),
      [["branch-failed", "error", "limit hit"]],
    ],
    [
      "a terminal reason",
      withResearch({ terminalReason: "user-cancelled" }),
      [["research-terminal", "error", "user-cancelled"]],
    ],
    [
      "a summary failure",
      withResearch({ summaryFailure: "model refused" }),
      [["summary-failed", "error", "model refused"]],
    ],
    [
      "skipped and blocked branches",
      withResearch({
        works: [
          work({ state: "skipped", terminalReason: "no budget" }),
          work({ workId: "w-2", state: "blocked", terminalReason: "dependency failed" }),
        ],
      }),
      [
        ["branch-skipped", "warning", "no budget"],
        ["branch-blocked", "warning", "dependency failed"],
      ],
    ],
    [
      "works left running or pending after the research completed",
      withResearch({
        phaseAfter: "completed",
        works: [work({ state: "running" }), work({ workId: "w-2", state: "pending" })],
      }),
      [
        ["work-unfinished", "warning", "w-1"],
        ["work-unfinished", "warning", "w-2"],
      ],
    ],
    [
      "a work left pending after the research failed",
      withResearch({ phaseAfter: "failed", works: [work({ state: "pending" })] }),
      [["work-unfinished", "warning", "w-1"]],
    ],
    [
      "a partial finding",
      withResearch({ works: [work({ partial: true })] }),
      [["branch-partial", "warning", "w-1"]],
    ],
    [
      "a finding without citations next to a cited one",
      withResearch({
        works: [
          work({ findingChars: 10, citationTokens: 0 }),
          work({ workId: "w-2", findingChars: 10, citationTokens: 1 }),
        ],
      }),
      [["finding-uncited", "warning", "w-1"]],
    ],
    [
      "an attempt error",
      withResearch({ works: [work({ runs: [{ attempt: 2, error: "timeout" }] })] }),
      [["attempt-error", "warning", "timeout"]],
    ],
    [
      "a closed budget",
      withResearch({ budget: { closedReason: "exhausted", closedDimension: "searches" } }),
      [["budget-closed", "warning", "exhausted searches"]],
    ],
    [
      "exhausted discovery cycles",
      withResearch({
        cycleDecisions: [
          { ordinal: 1, decision: "exhausted", reason: "early" },
          { ordinal: 2, decision: "exhausted", reason: "no new tests" },
        ],
      }),
      [["cycles-exhausted", "warning", "no new tests"]],
    ],
    [
      "a single inconclusive hypothesis next to settled ones",
      withResearch({
        hypotheses: [
          { hypothesisId: "h1", status: "inconclusive" },
          { hypothesisId: "h2", status: "supported" },
          { hypothesisId: "h3", status: "refuted" },
        ],
      }),
      [["hypotheses-open", "warning", "1"]],
    ],
    ["omitted works", withResearch({ omittedWorks: 1 }), [["works-omitted", "info", "1"]]],
  ];

  it.each(rows)("reports %s with its severity and detail", (_name, input, expected) => {
    expect(attentionItems(input).map((i) => [i.code, i.severity, i.detail])).toEqual(expected);
  });

  it("lists errors before warnings before info and keeps the recorded order inside a severity", () => {
    const items = attentionItems(
      report({
        findings: {
          findings: [
            finding("info", "i1"),
            finding("warning", "w1"),
            finding("error", "e1"),
            finding("warning", "w0"),
            finding("error", "e0"),
          ],
        },
      }),
    );

    expect(items.map((item) => item.code)).toEqual(["e1", "e0", "w1", "w0", "i1"]);
  });

  it("ignores unfinished works while the research runs and exhausted cycles that were followed by another", () => {
    const items = attentionItems(
      withResearch({
        phaseAfter: "synthesizing",
        works: [work({ state: "running" })],
        cycleDecisions: [
          { ordinal: 1, decision: "exhausted", reason: "early" },
          { ordinal: 2, decision: "continue", reason: "more tests" },
        ],
      }),
    );

    expect(items).toEqual([]);
  });

  it("points branch items at the branch table and the other research items at the research card", () => {
    const items = attentionItems(
      withResearch({
        terminalReason: "stopped",
        omittedWorks: 2,
        works: [work({ state: "failed" })],
      }),
    );

    expect(items.map((item) => [item.code, item.anchor])).toEqual([
      ["research-terminal", "dr-deep-research"],
      ["branch-failed", "dr-branches"],
      ["works-omitted", "dr-branches"],
    ]);
  });

  it("reports a budget closed by the user as info", () => {
    const [item] = attentionItems(
      withResearch({ budget: { closedReason: "user", closedDimension: null } }),
    );

    expect([item.severity, item.detail]).toEqual(["info", "user"]);
  });

  it("skips null, scalar and non-array entries of saved works, runs, hypotheses and cycles and reads text fields as text only", () => {
    const hostile = withResearch({
      works: [
        null,
        work({
          state: "failed",
          terminalReason: ["r"],
          runner: "sub-agent s-1",
          runs: [
            null,
            5,
            { attempt: 2, error: { e: 1 }, searches: 3 },
            { attempt: 3, error: "boom" },
          ],
        }),
        "w",
      ],
      hypotheses: { status: "inconclusive" },
      cycleDecisions: [{ decision: "exhausted", reason: ["r"] }, null],
    });

    expect(attentionItems(hostile).map((item) => [item.code, item.detail])).toEqual([
      ["branch-failed", "w-1"],
      ["attempt-error", "boom"],
      ["cycles-exhausted", ""],
    ]);
    expect(headerMetrics(hostile).map((metric) => [metric.label, metric.value])).toEqual([
      ["Errors", "1"],
      ["Warnings", "2"],
      ["Branches", "0 / 1"],
      ["Sessions", "1"],
      ["Searches", "3"],
    ]);
    expect(attentionItems(withResearch({ works: "x" }))).toEqual([]);
    expect(headerMetrics(withResearch({ works: "x" }))).toEqual([]);
  });
});

describe("attention items of tool calls, output limits and sub-agent sessions", () => {
  const loop = (...calls: unknown[]) => ({
    thinkingLoop: { rounds: [{ round: 2, toolCalls: calls }] },
  });
  const summary = (overrides: Overrides) =>
    attentionItems(report(overrides)).map((item) => [
      item.code,
      item.severity,
      item.title,
      item.detail,
      item.anchor,
    ]);

  it("lists a failed turn as an error with its recorded reason and says when none was recorded", () => {
    const failed = (extra: Overrides) => report({ stats: { status: "failed", ...extra } });

    expect(attentionItems(failed({ terminalReason: "Rejected (research-invalid-plan)" }))).toEqual([
      {
        severity: "error",
        code: "run-failed",
        title: "The turn failed",
        detail: "Rejected (research-invalid-plan)",
      },
    ]);
    expect(attentionItems(failed({}))[0]?.detail).toBe("No reason was recorded.");
    expect(attentionItems(report({ stats: { status: "completed" } }))).toEqual([]);
  });

  it("lists failed tool calls as a warning and skipped ones as info with round and reason, skipping entries that are not records", () => {
    const calls = [
      { name: "search_web", status: "failed", reason: "timeout", errorCode: "web-fetch-timeout" },
      { name: "fetch_url", status: "skipped", reason: "budget", errorCode: "budget" },
      { name: 7, status: "failed", errorCode: "<script>" },
      null,
      "x",
    ];

    expect(summary({ reasoning: loop(...calls) })).toEqual([
      [
        "tool-calls-failed",
        "warning",
        "Tool calls failed: 2",
        "search_web (round 2: timeout, web-fetch-timeout), unknown (round 2: unknown)",
        "dr-run-trace",
      ],
      [
        "tool-calls-skipped",
        "info",
        "Tool calls skipped: 1",
        "fetch_url (round 2: budget)",
        "dr-run-trace",
      ],
    ]);
    const many = Array.from({ length: 7 }, () => ({ name: "t", status: "failed" }));
    expect(summary({ reasoning: loop(...many) })[0][3]).toContain("and 2 more");
  });

  it("reports output-limit hits from the run total only when no stage names them", () => {
    const usage = { inputTokens: 1, outputTokens: 1, requests: 5, limitedRequests: 2 };
    const stages = [{ stage: "writing", inputTokens: 1, outputTokens: 1, limitedRequests: 2 }];

    expect(summary({ usage })).toEqual([
      [
        "output-limited",
        "warning",
        "Model output was cut at its limit",
        "2 of 5 requests.",
        undefined,
      ],
    ]);
    expect(
      summary({ usage, deepResearch: research({ tokensByStage: stages }) })[0].slice(0, 2),
    ).toEqual(["stage-output-limited", "warning"]);
    expect(summary({ usage: { ...usage, limitedRequests: 0 } })).toEqual([]);
  });

  it("names page extraction when every cut request was one and splits the counts of a stage that mixes both", () => {
    const stage = (
      name: string,
      limited: number,
      extraction: number,
      limitedExtraction: number,
    ) => ({
      stage: name,
      inputTokens: 1,
      outputTokens: 1,
      limitedRequests: limited,
      extractionRequests: extraction,
      limitedExtractionRequests: limitedExtraction,
    });
    const items = (tokensByStage: object[]) =>
      summary({ deepResearch: research({ tokensByStage }) }).map((item) => item.slice(0, 4));

    expect(items([stage("gathering", 40, 60, 40), stage("writing", 2, 3, 2)])).toEqual([
      [
        "extraction-output-limited",
        "warning",
        "Page extraction was cut at its output limit",
        "gathering (40), writing (2)",
      ],
    ]);
    expect(
      items([
        stage("gathering", 40, 60, 33),
        stage("writing", 2, 3, 2),
        { stage: "verifying", inputTokens: 1, outputTokens: 1, limitedRequests: 1 },
      ]),
    ).toEqual([
      [
        "stage-output-limited",
        "warning",
        "Model output was cut at its limit",
        "gathering (7 answer, 33 extraction), writing (0 answer, 2 extraction), verifying (1)",
      ],
    ]);
  });

  it("groups the failed steps of each run of a sub-agent session by failure code and points at the branch or the sub-agent card", () => {
    const failed = (failureCode: string) => traceStep({ status: "failed", failureCode });
    const steps = [
      failed("page-evidence-full"),
      failed("page-evidence-full"),
      failed("web-fetch-empty-content"),
    ];
    const branch = { ...sessionTrace("s-1", steps), branchId: "b-1" };
    const lost = sessionTrace("s-2", [failed("x")], { status: "failed" });
    const cut = sessionTrace("s-4", [
      { kind: "request", stopReason: "length" },
      { kind: "request", stopReason: "complete" },
    ]);

    const items = summary({ subAgents: [branch, lost, cut, sessionTrace("s-3", [traceStep()])] });

    expect(items).toEqual([
      [
        "sub-agent-steps-failed",
        "warning",
        "Failed steps in s-2 (attempt 1): 1",
        "x ×1",
        "dr-sub-agents",
      ],
      [
        "sub-agent-output-limited",
        "warning",
        "Model output cut at its limit in s-4 (attempt 1)",
        "1 of 2 requests.",
        "dr-sub-agents",
      ],
      [
        "sub-agent-steps-failed",
        "info",
        "Failed steps in b-1 (attempt 1): 3",
        "page-evidence-full ×2, web-fetch-empty-content ×1",
        "dr-sub-agents",
      ],
    ]);
  });
});
