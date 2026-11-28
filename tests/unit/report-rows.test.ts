import { branchRows, stageRows, timelineRows } from "@apps/obsidian/ui/diagnostics/report/rows";
import { researchReport, researchRun, researchWork } from "../support/diagnosticReport";

const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();

const timed = (start: number, end: number) => ({ startedAt: at(start), endedAt: at(end) });

describe("report rows", () => {
  it("measures a stage only when both its times are readable and ordered, and skips unreadable entries", () => {
    const report = researchReport({
      tokensByStage: [
        { stage: "gather", inputTokens: 5, outputTokens: 2, requests: 3, ...timed(0, 12.5) },
        { stage: "no-end", inputTokens: 1, outputTokens: 1, startedAt: at(1) },
        { stage: "backwards", inputTokens: 1, outputTokens: 1, ...timed(9, 3) },
        { stage: "garbled", inputTokens: 1, outputTokens: 1, startedAt: "soon", endedAt: "later" },
        { stage: "wrong-type", inputTokens: "7" as never, outputTokens: 1 },
        null as never,
        { inputTokens: 1, outputTokens: 1 } as never,
      ],
    });

    expect(stageRows(report)).toEqual([
      {
        stage: "gather",
        ...timed(0, 12.5),
        durationMs: 12_500,
        inputTokens: 5,
        outputTokens: 2,
        requests: 3,
      },
      { stage: "no-end", startedAt: at(1), inputTokens: 1, outputTokens: 1 },
      { stage: "backwards", ...timed(9, 3), inputTokens: 1, outputTokens: 1 },
      { stage: "garbled", inputTokens: 1, outputTokens: 1 },
      { stage: "wrong-type", inputTokens: 0, outputTokens: 1 },
    ]);
  });

  it("joins the plan to each work and folds its runs: first start, last end, last session, summed counts, merged tools", () => {
    const report = researchReport({
      plan: {
        revision: 1,
        preset: "thorough",
        limits: {},
        branches: [
          {
            branchId: "b-1",
            title: "Pricing",
            sourceScope: "webOnly",
            enabled: true,
            priority: "required",
            dependsOn: ["b-0"],
          },
        ],
      },
      works: [
        researchWork({
          workId: "w-1",
          runner: "sub-agent s-last",
          attempts: 2,
          partial: true,
          findingChars: 40,
          citationTokens: 3,
          runs: [
            researchRun({
              rounds: 2,
              searches: null,
              evidenceItems: 1,
              tools: { search_web: 1, fetch_web_page: 1 },
              sessionId: "s-first",
              ...timed(10, 20),
            }),
            researchRun({
              attempt: 2,
              rounds: 3,
              searches: 4,
              evidenceItems: null,
              tools: { search_web: 2 },
              sessionId: "s-last",
              ...timed(25, 40),
            }),
          ],
        }),
        researchWork({
          workId: "w-2",
          kind: "test",
          branchId: "ghost",
          runner: "none",
          runs: [researchRun({ rounds: null, searches: null, evidenceItems: null })],
        }),
      ],
    });

    const [joined, orphan] = branchRows(report);

    expect(joined).toEqual({
      workId: "w-1",
      kind: "gather",
      branchId: "b-1",
      title: "Pricing",
      scope: "webOnly",
      priority: "required",
      dependsOn: ["b-0"],
      runner: "sub-agent",
      sessionId: "s-last",
      state: "completed",
      attempts: 2,
      ...timed(10, 40),
      durationMs: 30_000,
      rounds: 5,
      searches: 4,
      tools: { search_web: 3, fetch_web_page: 1 },
      evidenceItems: 1,
      findingChars: 40,
      citations: 3,
      partial: true,
      errors: [],
    });
    expect(orphan).toMatchObject({
      title: "ghost",
      scope: "",
      dependsOn: [],
      kind: "test",
      rounds: null,
      searches: null,
      evidenceItems: null,
      tools: {},
    });
  });

  it("collects run errors and the terminal reason of a failed, skipped or blocked work once each", () => {
    const row = (state: string, terminalReason: string | null, errors: (string | undefined)[]) =>
      branchRows(
        researchReport({
          works: [
            researchWork({
              state,
              terminalReason,
              runs: errors.map((error) => researchRun({ error })),
            }),
          ],
        }),
      )[0].errors;

    expect(row("failed", "out of budget", ["timeout", undefined, "timeout"])).toEqual([
      "timeout",
      "out of budget",
    ]);
    expect(row("skipped", "no sources", [])).toEqual(["no sources"]);
    expect(row("blocked", "needs b-0", [])).toEqual(["needs b-0"]);
    expect(row("completed", "ignored", ["late retry"])).toEqual(["late retry"]);
  });

  it("parses the runner and falls back to the session named in it only when no run recorded one", () => {
    const row = (runner: string, sessionId?: string) =>
      branchRows(
        researchReport({ works: [researchWork({ runner, runs: [researchRun({ sessionId })] })] }),
      )[0];

    expect(row("sub-agent s-7")).toMatchObject({ runner: "sub-agent", sessionId: "s-7" });
    expect(row("sub-agent s-7", "s-run")).toMatchObject({
      runner: "sub-agent",
      sessionId: "s-run",
    });
    expect(row("sub-agent unknown").sessionId).toBeUndefined();
    expect(row("sub-agent")).toMatchObject({ runner: "sub-agent" });
    expect(row("main")).toMatchObject({ runner: "main" });
    expect(row("none")).toMatchObject({ runner: "none" });
    expect(row("main")).not.toHaveProperty("sessionId");
  });

  it("keeps hostile tool names as plain keys and survives malformed works", () => {
    const hostile = JSON.parse('{"__proto__": 2, "search_web": "many"}') as Record<string, number>;
    const report = researchReport({
      works: [
        researchWork({ runs: [researchRun(), researchRun()] }),
        { workId: 5 } as never,
        null as never,
        researchWork({ workId: "w-3", runs: null as never, kind: "mystery" as never }),
      ],
    });

    for (const run of report.deepResearch?.works[0].runs ?? []) run.tools = hostile;

    const rows = branchRows(report);

    expect(rows.map((row) => row.workId)).toEqual(["w-1", "w-3"]);
    expect(Object.keys(rows[0].tools)).toEqual(["__proto__"]);
    expect(Object.getOwnPropertyDescriptor(rows[0].tools, "__proto__")?.value).toBe(4);
    expect(Object.getPrototypeOf(rows[0].tools)).toBe(Object.prototype);
    expect(rows[1]).toMatchObject({ kind: "gather", rounds: null });
  });
});

describe("timeline rows", () => {
  const worksAt = (...spans: [number, number][]) =>
    spans.map(([start, end], index) =>
      researchWork({
        workId: `w-${index + 1}`,
        branchId: `b-${index + 1}`,
        runs: [researchRun(timed(start, end))],
      }),
    );

  it("draws a sequential run as a staircase of stage and branch rows ordered by start", () => {
    const report = researchReport({
      tokensByStage: [{ stage: "writing", inputTokens: 3, outputTokens: 4, ...timed(30, 40) }],
      works: [
        ...worksAt([10, 20], [0, 10]),
        researchWork({
          workId: "w-3",
          kind: "follow-up",
          state: "failed",
          runs: [researchRun(timed(20, 30))],
        }),
      ],
    });

    const model = timelineRows(report);

    expect(model.columns).toBe(50);
    expect(model.totalMs).toBe(40_000);
    expect(model.rows.map((row) => [row.id, row.startColumn, row.spanColumns])).toEqual([
      ["w-2", 0, 13],
      ["w-1", 12, 13],
      ["w-3", 25, 13],
      ["stage:writing", 37, 13],
    ]);
    expect(model.rows[2]).toMatchObject({
      kind: "follow-up",
      label: "b-1 · follow-up",
      state: "failed",
    });
    expect(model.rows[3]).toMatchObject({ kind: "stage", label: "writing", tokens: 7 });
    expect(model.rows[3]).not.toHaveProperty("state");
  });

  it("lets parallel branches overlap and rounds the start down and the width up", () => {
    const model = timelineRows(researchReport({ works: worksAt([0, 20], [3, 10]) }));

    expect(model.rows.map((row) => [row.startColumn, row.spanColumns])).toEqual([
      [0, 50],
      [7, 18],
    ]);
  });

  it("gives a one-millisecond row one column and clamps a row that starts at the very end to the last column", () => {
    const report = researchReport({
      works: worksAt([0, 20]),
      tokensByStage: [
        { stage: "blink", inputTokens: 0, outputTokens: 0, startedAt: at(10), endedAt: at(10.001) },
        { stage: "end", inputTokens: 0, outputTokens: 0, ...timed(20, 20) },
      ],
    });

    const columns = timelineRows(report).rows.map((row) => [
      row.id,
      row.startColumn,
      row.spanColumns,
    ]);

    expect(columns).toEqual([
      ["w-1", 0, 50],
      ["stage:blink", 25, 1],
      ["stage:end", 49, 1],
    ]);
    const instant = timelineRows(
      researchReport({
        tokensByStage: [{ stage: "only", inputTokens: 0, outputTokens: 0, ...timed(5, 5) }],
      }),
    );
    expect(instant.totalMs).toBe(0);
    expect(instant.rows).toMatchObject([{ startColumn: 0, spanColumns: 1 }]);
  });

  it("leaves out rows without both times and reports a zero span when none has them", () => {
    const partial = researchReport({
      tokensByStage: [{ stage: "open", inputTokens: 1, outputTokens: 1, startedAt: at(0) }],
      works: [
        researchWork({ runs: [researchRun({ startedAt: at(1) })] }),
        ...worksAt([2, 4]).map((work) => ({ ...work, workId: "w-timed" })),
      ],
    });

    expect(timelineRows(partial).rows.map((row) => row.id)).toEqual(["w-timed"]);
    expect(timelineRows(partial).totalMs).toBe(2_000);
    expect(timelineRows(researchReport({ works: [researchWork()] }))).toEqual({
      columns: 50,
      rows: [],
      totalMs: 0,
    });
  });
});
