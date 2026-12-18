import { describe, expect, it } from "vitest";

import {
  MAX_TRACE_RUNS,
  MAX_TRACE_SESSIONS,
  MAX_TRACE_STEPS,
  MAX_TRACE_TOTAL_STEPS,
  TRACE_ARGS_CHARS,
  TRACE_LABEL_CHARS,
  buildSessionTraces,
} from "@application/use-cases/sub-agent/sessionTrace";
import { redactSensitiveText } from "@shared";
import { MAX_TRACE_TOOL_COUNTS } from "@core/diagnosticsTrace";
import type { SubAgentObservationRecord } from "@core/research";
import { AT } from "../support/subAgentSessions";
import {
  evictedRow,
  importRow,
  phaseRow,
  runSummary,
  toolRow,
  traceInputs,
  traceSession,
  usageRow,
} from "../support/subAgentInspection";

const redactSecret = (text: string) => text.replaceAll("SECRET", "[redacted]");

function tools(runId: string, count: number, sessionId = "s1"): SubAgentObservationRecord[] {
  return Array.from({ length: count }, (_, index) =>
    toolRow(runId, `t${index}`, index + 1, { label: `step ${index}` }, sessionId),
  );
}

describe("buildSessionTraces", () => {
  it("keeps the sessions of the parent in this chat and takes the branch from a research scope only", () => {
    const own = traceSession("s-branch", [], {
      budgetPolicy: { type: "required-scope", scopeId: "research:r1:b2" },
    });
    const local = traceSession("s-local", [], { budgetPolicy: { type: "local" } });
    const otherScope = traceSession("s-other", [], {
      budgetPolicy: { type: "required-scope", scopeId: "scope-1" },
    });
    const otherParent = traceSession("s-parent", [], { parentRunId: "parent-2" });
    const otherChat = traceSession("s-chat", [], { chatSessionId: "chat-2" });

    const traces = buildSessionTraces(
      traceInputs([own, local, otherScope, otherParent, otherChat]),
      "parent-1",
    );

    expect(traces.map((trace) => [trace.sessionId, trace.branchId])).toEqual([
      ["s-branch", "b2"],
      ["s-local", undefined],
      ["s-other", undefined],
    ]);
    expect(buildSessionTraces({ ...traceInputs([own]), state: null }, "parent-1")).toEqual([]);
  });

  it("keeps only the runs the parent started in a session that a later parent continued", () => {
    const continued = traceSession(
      "s-continued",
      [
        runSummary("r-old", "s-continued", { parentRunId: "parent-1" }),
        runSummary("r-mid", "s-continued", { parentRunId: "parent-1" }),
        runSummary("r-new", "s-continued", { parentRunId: "parent-2" }),
      ],
      { parentRunId: "parent-2" },
    );

    const [trace] = buildSessionTraces(traceInputs([continued]), "parent-2");

    expect(trace.runs.map((run) => run.runId)).toEqual(["r-new"]);
    expect(trace.omittedRuns).toBe(0);
  });

  it("orders usage requests, then tools by sequence, then the phase, with request tokens", () => {
    const run = runSummary("r1", "s1");
    const observation = [
      toolRow("r1", "late", 2, { label: "second" }),
      phaseRow("r1", "writing"),
      usageRow("r1", "q1", { inputTokens: 10, outputTokens: 3 }),
      toolRow("r1", "early", 1, { label: "first" }),
      usageRow("r1", "q2", { inputTokens: 20 }),
      usageRow("r1", "q3", { inputTokens: 30 }, "s1", true),
      toolRow("r1", "foreign", 3, { label: "foreign" }, "s9"),
    ];

    const [{ runs }] = buildSessionTraces(
      traceInputs([traceSession("s1", [run])], observation),
      "parent-1",
    );

    expect(runs[0].steps.map((step) => [step.kind, step.label ?? step.message])).toEqual([
      ["request", undefined],
      ["request", undefined],
      ["request", undefined],
      ["tool", "first"],
      ["tool", "second"],
      ["phase", "writing"],
    ]);
    expect(runs[0].steps.slice(0, 3)).toEqual([
      { kind: "request", inputTokens: 10, outputTokens: 3 },
      { kind: "request", inputTokens: 20 },
      { kind: "request", inputTokens: 30 },
    ]);
  });

  it("carries the stop reason of a request and ignores a value that is not one", () => {
    const observation = [
      usageRow("r1", "q1", { inputTokens: 1 }, "s1", false, "length"),
      usageRow("r1", "q2", { inputTokens: 2 }, "s1", false, "<b>made up</b>"),
    ];

    const [{ runs }] = buildSessionTraces(
      traceInputs([traceSession("s1", [runSummary("r1", "s1")])], observation),
      "parent-1",
    );

    expect(runs[0].steps.map((step) => step.stopReason)).toEqual(["length", undefined]);
  });

  it("drops evicted usage, marks evicted tools and phases, omits debug fields without debug capture and never copies MCP arguments", () => {
    const observation = [
      {
        ...usageRow("r1", "q1", { inputTokens: 1 }),
        evicted: { reason: "chat size limit" as const },
      },
      evictedRow("tool-end", "tool:r1:t1", "r1"),
      evictedRow("phase", "phase:r1", "r1"),
      toolRow("r1", "t2", 5, { args: { q: "x" }, resultJson: '{"a":1}' }),
      toolRow("r1", "t3", 6, {
        name: "mcp_tracker_search_issues",
        args: { q: "private" },
        resultJson: '{"a":1}',
      }),
      toolRow("r1", "t4", 7, {
        name: "add_to_index",
        args: { url: "https://claimed.example.com/page" },
        resultJson: '{"a":1}',
      }),
    ];
    const record = traceSession("s1", [runSummary("r1", "s1")]);

    const without = buildSessionTraces(traceInputs([record], observation), "parent-1");
    const withDebug = buildSessionTraces(
      traceInputs([record], observation, { debug: true }),
      "parent-1",
    );

    expect(without[0].runs[0].steps.map((step) => step.message)).toEqual([
      "evicted",
      undefined,
      undefined,
      undefined,
      "evicted",
    ]);
    expect(without[0].runs[0].steps[1]).not.toHaveProperty("argsSummary");
    expect(without[0].runs[0].steps[1]).not.toHaveProperty("resultChars");
    expect(withDebug[0].runs[0].steps[1]).toMatchObject({
      argsSummary: '{"q":"x"}',
      resultChars: 7,
    });
    expect(withDebug[0].runs[0].steps[2]).toMatchObject({
      name: "mcp_tracker_search_issues",
      resultChars: 7,
    });
    expect(withDebug[0].runs[0].steps[2]).not.toHaveProperty("argsSummary");
    expect(withDebug[0].runs[0].steps[3]).toMatchObject({ name: "add_to_index", resultChars: 7 });
    expect(withDebug[0].runs[0].steps[3]).not.toHaveProperty("argsSummary");
  });

  it("redacts every text and cuts the label and the arguments at their limits", () => {
    const exactLabel = "l".repeat(TRACE_LABEL_CHARS);
    const observation = [
      toolRow("r1", "t1", 1, {
        name: "name SECRET",
        label: `${exactLabel}x`,
        args: { q: `SECRET ${"a".repeat(TRACE_ARGS_CHARS)}` },
      }),
      toolRow("r1", "t2", 2, { label: exactLabel }),
      toolRow("r1", "t3", 3, { label: "label SECRET" }),
      toolRow("r1", "t4", 4, { name: "n".repeat(TRACE_LABEL_CHARS + 1) }),
      phaseRow("r1", "phase SECRET"),
    ];
    const record = traceSession("s1", [runSummary("r1", "s1", { command: "do SECRET" })]);

    const [trace] = buildSessionTraces(
      traceInputs([record], observation, { debug: true, redact: redactSecret }),
      "parent-1",
    );
    const [first, second, third, fourth, phase] = trace.runs[0].steps;

    expect(first.name).toBe("name [redacted]");
    expect(first.label).toBe(exactLabel);
    expect(second.label).toBe(exactLabel);
    expect(third.label).toBe("label [redacted]");
    expect(fourth.name).toBe("n".repeat(TRACE_LABEL_CHARS));
    expect(first.argsSummary).toHaveLength(TRACE_ARGS_CHARS);
    expect(first.argsSummary).toBe(`{"q":"[redacted] ${"a".repeat(TRACE_ARGS_CHARS - 17)}`);
    expect(phase.message).toBe("phase [redacted]");
    expect(trace.description).toBe("do [redacted]");
  });

  it("reads the failure code of a failed call and its duration, and ignores the badge of a clean one", () => {
    const observation = [
      toolRow("r1", "bad", 1, {
        status: "failed",
        completedAt: "2026-10-26T10:00:02.500Z",
        badge: { text: "web-fetch-failed" },
      }),
      toolRow("r1", "ok", 2, { badge: { text: "notice" } }),
      toolRow("r1", "zero", 3, { completedAt: AT, round: 0 }),
      toolRow("r1", "backwards", 4, { completedAt: "2026-10-26T09:59:00.000Z", round: -1 }),
    ];

    const [trace] = buildSessionTraces(
      traceInputs([traceSession("s1", [runSummary("r1", "s1")])], observation),
      "parent-1",
    );

    expect(trace.runs[0].steps[0]).toMatchObject({
      status: "failed",
      failureCode: "web-fetch-failed",
      durationMs: 2500,
    });
    expect(trace.runs[0].steps[1]).not.toHaveProperty("failureCode");
    expect(trace.runs[0].steps[1]).not.toHaveProperty("durationMs");
    expect(trace.runs[0].steps[2]).toMatchObject({ durationMs: 0, round: 0 });
    expect(trace.runs[0].steps[3]).not.toHaveProperty("durationMs");
    expect(trace.runs[0].steps[3]).not.toHaveProperty("round");
  });

  it("keeps the first steps of a run up to the cap and counts the rest as omitted", () => {
    const observation = [...tools("r1", MAX_TRACE_STEPS), ...tools("r2", MAX_TRACE_STEPS + 1)];
    const record = traceSession("s1", [runSummary("r1", "s1"), runSummary("r2", "s1")]);

    const [trace] = buildSessionTraces(traceInputs([record], observation), "parent-1");

    expect(trace.runs.map((run) => [run.steps.length, run.omittedSteps])).toEqual([
      [MAX_TRACE_STEPS, 0],
      [MAX_TRACE_STEPS, 1],
    ]);
    expect(trace.runs[1].steps.at(-1)?.label).toBe(`step ${MAX_TRACE_STEPS - 1}`);
  });

  it("stops adding steps at the total cap across sessions and counts the remainder as omitted", () => {
    const sessionIds = ["s1", "s2", "s3", "s4"];
    const runsOf = (sessionId: string) =>
      Array.from({ length: MAX_TRACE_RUNS }, (_, index) => `${sessionId}-r${index}`);
    const observation = sessionIds.flatMap((sessionId) =>
      runsOf(sessionId).flatMap((runId) => tools(runId, MAX_TRACE_STEPS, sessionId)),
    );
    const records = sessionIds.map((sessionId) =>
      traceSession(
        sessionId,
        runsOf(sessionId).map((runId) => runSummary(runId, sessionId)),
      ),
    );

    const traces = buildSessionTraces(traceInputs(records, observation), "parent-1");
    const runs = traces.flatMap((trace) => trace.runs);

    expect(runs.reduce((sum, run) => sum + run.steps.length, 0)).toBe(MAX_TRACE_TOTAL_STEPS);
    expect(runs.reduce((sum, run) => sum + run.omittedSteps, 0)).toBe(
      4 * MAX_TRACE_RUNS * MAX_TRACE_STEPS - MAX_TRACE_TOTAL_STEPS,
    );
    expect(traces[3].runs.map((run) => run.steps.length)).toEqual([60, 0, 0, 0, 0, 0]);
    expect(traces[3].runs[0].omittedSteps).toBe(20);
  });

  it("reads admitted evidence and unavailable citations from the committed import only", () => {
    const records = [
      traceSession("s1", [runSummary("r1", "s1"), runSummary("r2", "s1"), runSummary("r3", "s1")]),
    ];
    const imports = [
      importRow("r1", "committed", 2, "a [source unavailable] b [source unavailable]"),
      {
        ...importRow("r1", "committed", 3, "a [source unavailable] b [source unavailable]"),
        droppedEvidence: 22,
        droppedLabels: [
          "SECRET-id",
          "L".repeat(300),
          ...Array.from({ length: 20 }, (_, index) => `d${index}`),
        ],
      },
      importRow(
        "r1",
        "tombstoned",
        9,
        "[source unavailable] [source unavailable] [source unavailable]",
      ),
      { ...importRow("r3", "committed", 1, "text"), droppedEvidence: 0 },
      {
        ...importRow("r2", "prepared", 9, "[source unavailable]"),
        droppedEvidence: 4,
        droppedLabels: ["x"],
      },
      {
        ...importRow("r2", "tombstoned", 9, "[source unavailable]"),
        droppedEvidence: 4,
        droppedLabels: ["x"],
      },
    ];

    const [trace] = buildSessionTraces(
      traceInputs(records, [], { imports, redact: redactSecret }),
      "parent-1",
    );

    expect(trace.runs[0]).toMatchObject({
      admittedEvidence: 3,
      unavailableCitations: 2,
      droppedEvidence: 22,
      droppedLabels: [
        "[redacted]-id",
        "L".repeat(200),
        ...Array.from({ length: 18 }, (_, index) => `d${index}`),
      ],
    });
    expect(trace.runs[2]).toMatchObject({ droppedEvidence: 0 });
    expect(trace.runs[2]).not.toHaveProperty("droppedLabels");
    expect(trace.runs[1]).not.toHaveProperty("admittedEvidence");
    expect(trace.runs[1]).not.toHaveProperty("unavailableCitations");
    expect(trace.runs[1]).not.toHaveProperty("droppedEvidence");
    expect(trace.runs[1]).not.toHaveProperty("droppedLabels");
    expect(JSON.stringify(trace)).not.toContain("a [source");
  });

  it("keeps the newest sessions and the last runs and counts the omitted runs", () => {
    const sessions = Array.from({ length: MAX_TRACE_SESSIONS + 1 }, (_, index) =>
      traceSession(
        `s${String(index).padStart(2, "0")}`,
        index === 12
          ? Array.from({ length: MAX_TRACE_RUNS + 1 }, (__, run) => runSummary(`r${run}`, "s12"))
          : [],
        { createdAt: `2026-10-26T10:${String(index).padStart(2, "0")}:00.000Z` },
      ),
    ).reverse();

    const traces = buildSessionTraces(traceInputs(sessions), "parent-1");

    expect(traces).toHaveLength(MAX_TRACE_SESSIONS);
    expect(traces[0].sessionId).toBe("s01");
    expect(traces.at(-1)?.sessionId).toBe("s12");
    expect(traces.at(-1)?.runs.map((run) => run.runId)).toEqual([
      "r1",
      "r2",
      "r3",
      "r4",
      "r5",
      "r6",
    ]);
    expect(traces.at(-1)?.omittedRuns).toBe(1);
    expect(traces[0].omittedRuns).toBe(0);
  });

  it("carries bounded source counts and redacts a quoted failure before clipping the trace", () => {
    const run = runSummary("r1", "s1");
    const tally = {
      sourceId: "brave",
      queried: 1,
      empty: 0,
      failed: 1,
      skipped: 0,
      results: 2,
      lastFailure: `Blocked: ${"x".repeat(85)} {"apiKey":"fake-private ${"x".repeat(130)}"} trailing details`,
    };
    run.usage.webSources = [
      tally,
      { ...tally, sourceId: "provider?apiKey=fake-source" },
      ...Array.from({ length: 16 }, (_, index) => ({ ...tally, sourceId: `source-${index}` })),
    ];

    const [trace] = buildSessionTraces(
      traceInputs([traceSession("s1", [run])], [], { redact: redactSensitiveText }),
      "parent-1",
    );

    const { webSources } = trace.runs[0].usage;
    expect(webSources).toHaveLength(15);
    expect(webSources?.[0]).toEqual({
      ...tally,
      lastFailure: redactSensitiveText(tally.lastFailure).slice(0, 120),
    });
    expect(JSON.stringify(webSources)).not.toMatch(/fake-(private|source)/);
  });

  it("reports the run header with reported counts only, at most twenty tool counts and a safe terminal reason", () => {
    const tools = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`tool_${index}`, 1]));
    const surplusTools = tools(MAX_TRACE_TOOL_COUNTS);
    const keptTools = tools(MAX_TRACE_TOOL_COUNTS - 1);
    const run = runSummary("r1", "s1", {
      attempt: 2,
      status: "failed",
      terminalReason: "Bad Reason SECRET",
      evidenceCount: 4,
      usage: {
        inputTokens: 100,
        outputTokens: -1,
        searchCalls: 3,
        toolCounts: { search_web: 2, bad: -4, ...surplusTools },
        requestCount: 2,
        modelRounds: 1,
        toolCalls: 2,
        durationMs: 900,
        source: "provider",
      },
    });

    const [trace] = buildSessionTraces(traceInputs([traceSession("s1", [run])]), "parent-1");

    expect(trace.runs[0]).toEqual({
      runId: "r1",
      attempt: 2,
      status: "failed",
      startedAt: "2026-10-26T10:00:00.000Z",
      completedAt: "2026-10-26T10:00:00.000Z",
      usage: {
        inputTokens: 100,
        searchCalls: 3,
        toolCounts: { search_web: 2, ...keptTools },
        requestCount: 2,
        modelRounds: 1,
        toolCalls: 2,
        durationMs: 900,
      },
      terminalReason: "unknown",
      evidenceCount: 4,
      steps: [],
      omittedSteps: 0,
    });
  });
});
