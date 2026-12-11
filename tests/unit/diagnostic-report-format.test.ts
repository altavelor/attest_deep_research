import {
  extractResultHint,
  formatCount,
  groupToolCalls,
  isEmptySearchResult,
  isNoteworthyRound,
  toolCallSummary,
} from "@apps/obsidian/ui/diagnostics/report/format";
import { joinPromptParts } from "@core/diagnosticsPrompt";
import {
  MAX_PROMPT_INPUT_CHARS,
  MAX_PROMPT_SECTION_ID_CHARS,
  MAX_PROMPT_SECTIONS,
  MAX_PROMPT_SYSTEM_CHARS,
} from "@core/diagnosticsPromptTypes";
import { MAX_STAGE_ENTRIES } from "@core/diagnosticsRun";
import { MAX_TRACED_WEB_SEARCHES, MAX_TRACED_WEB_SOURCES } from "@core/diagnosticsWeb";
import {
  MAX_DIAGNOSTIC_ENTRIES,
  MAX_DIAGNOSTIC_RUNS_PER_WORK,
  MAX_DIAGNOSTIC_WORKS,
} from "@core/research/deepResearch";
import { headerMetrics } from "@apps/obsidian/ui/diagnostics/report/headerMetrics";
import {
  buildReasoningSection,
  buildRequestSection,
} from "@apps/obsidian/ui/diagnostics/report/sections";
import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import {
  webRequestsNode,
  webSourceSelectionNode,
  webSourceSelectionsNode,
} from "@apps/obsidian/ui/diagnostics/view/webSources";
import { webNodes } from "@apps/obsidian/ui/diagnostics/view/sections/input/request";
import { ReportNode } from "@apps/obsidian/ui/diagnostics/view/tree";
import { RunFlow, ThinkingLoopRound } from "@apps/obsidian/ui/diagnostics/report/types";
import {
  MAX_TRACE_RUNS,
  MAX_TRACE_SESSIONS,
  MAX_TRACE_STEPS,
  MAX_TRACE_DROPPED_LABELS,
  MAX_TRACE_TOOL_COUNTS,
  TRACE_DROPPED_LABEL_CHARS,
  TRACE_ARGS_CHARS,
  TRACE_LABEL_CHARS,
} from "@core/diagnosticsTrace";
import { minimalDiagnostics } from "../support/diagnosticReport";
import { plainText, rowTexts } from "../support/reportTree";
import {
  ContextDiagnostics,
  ToolCallDiagnostic,
  WebSourceSelectionDiagnostics,
} from "@core/diagnostics";

function call(overrides: Partial<ToolCallDiagnostic>): ToolCallDiagnostic {
  return {
    id: "1",
    name: "search_web",
    status: "success",
    arguments: {},
    round: 1,
    ...overrides,
  };
}

function round(overrides: Partial<ThinkingLoopRound>): ThinkingLoopRound {
  return {
    round: 1,
    phase: "research",
    promptDelta: null,
    toolCalls: [],
    reasoningSegments: [],
    hadTextOutput: false,
    classification: null,
    ...overrides,
  };
}

describe("buildReasoningSection tool-loop reconciliation", () => {
  it("reports tool calls recorded in d.tools even when the loop counters are hardcoded to 0", () => {
    const diagnostics = {
      thinking: {
        policyReason: "instant-selected",
        requiredTools: [],
        bootstrapChoice: { type: "auto" },
        satisfiedTools: [],
        repairedTools: [],
        rounds: 0,
        totalCalls: 0,
        duplicateCalls: 0,
        duplicatedCost: false,
      },
      tools: [
        call({ id: "a", round: 1 }),
        call({ id: "b", round: 1 }),
        call({ id: "c", round: 2 }),
      ],
    } as unknown as ContextDiagnostics;

    const section = buildReasoningSection(diagnostics);

    expect(section.thinkingLoop?.totalCalls).toBe(3);
    expect(section.thinkingLoop?.totalRounds).toBe(2);
  });

  it("keeps the strategy-reported counters when they already exceed the tool count", () => {
    const diagnostics = {
      thinking: {
        policyReason: "thinking-selected",
        requiredTools: [],
        bootstrapChoice: { type: "auto" },
        satisfiedTools: [],
        repairedTools: [],
        rounds: 3,
        totalCalls: 5,
        duplicateCalls: 0,
        duplicatedCost: false,
        finalAnswerSource: "clean-synthesis",
        contextAging: { passes: 1, results: 3, savedChars: 24_000 },
      },
      tools: [call({ id: "a", round: 1 })],
    } as unknown as ContextDiagnostics;

    const section = buildReasoningSection(diagnostics);

    expect(section.thinkingLoop?.totalCalls).toBe(5);
    expect(section.thinkingLoop?.totalRounds).toBe(3);
    expect(section.thinkingLoop?.finalAnswerSource).toBe("clean-synthesis");
    expect(section.thinkingLoop?.contextAging).toEqual({
      passes: 1,
      results: 3,
      savedChars: 24_000,
    });
  });
});

describe("report run data", () => {
  const usage = { inputTokens: 12, outputTokens: 3, requests: 2, limitedRequests: 1 };

  it("builds a flow without a schema version that copies the run usage only when all four counts are valid", () => {
    const report = buildRunFlow(minimalDiagnostics({ usage }));

    expect(report).not.toHaveProperty("schemaVersion");
    expect(report.usage).toEqual(usage);
    const metrics = headerMetrics(report);
    expect(metrics.find((metric) => metric.label === "Total tokens")?.value).toBe("12 / 3");
    expect(metrics.map((metric) => metric.label)).not.toContain("Cached input tokens");
    for (const broken of [
      undefined,
      { ...usage, requests: -1 },
      { ...usage, limitedRequests: "1" },
      { ...usage, inputTokens: Number.NaN },
      "12",
    ]) {
      const diagnostics = minimalDiagnostics({ usage: broken as never });
      expect(buildRunFlow(diagnostics).usage).toBeNull();
    }
    const stored = {
      runMode: "deep-research",
      researchDepth: "thorough",
      model: "x",
      searchMode: 3,
    };
    const settings = buildRunFlow(
      minimalDiagnostics({ settings: { ...stored, thinkingLevel: "y".repeat(300) } as never }),
    ).settings;
    expect(settings).toEqual({
      runMode: "deep-research",
      researchDepth: "thorough",
      thinkingLevel: "y".repeat(120),
    });
    for (const broken of [undefined, { ...stored, runMode: "other" }, "thinking"]) {
      const diagnostics = minimalDiagnostics({ settings: broken as never });
      expect(buildRunFlow(diagnostics).settings).toBeNull();
    }
    const prompt = (value: unknown) =>
      buildRunFlow(minimalDiagnostics({ prompt: value as never })).prompt;
    const half = MAX_PROMPT_INPUT_CHARS / 2 + 1;
    expect(
      prompt({
        extra: 1,
        system: {
          text: "s".repeat(MAX_PROMPT_SYSTEM_CHARS + 5),
          chars: 40_000.5,
          truncatedChars: 99,
        },
        history: { messages: 2, chars: 30, extra: 1 },
        input: [
          { role: "user", text: "u".repeat(half), chars: half, truncatedChars: 99, extra: 1 },
          { role: "assistant", text: "a".repeat(half), chars: half },
          { role: "robot", text: "r", chars: 1 },
          { role: "tool", text: 5, chars: 1 },
          { role: "system", text: "tail", chars: 4 },
        ],
      }),
    ).toEqual({
      system: {
        text: "s".repeat(MAX_PROMPT_SYSTEM_CHARS),
        chars: MAX_PROMPT_SYSTEM_CHARS + 5,
        truncatedChars: 5,
      },
      history: { messages: 2, chars: 30 },
      input: [
        { role: "user", text: "u".repeat(half), chars: half },
        { role: "assistant", text: "a".repeat(half - 2), chars: half, truncatedChars: 2 },
        { role: "system", text: "", chars: 4, truncatedChars: 4 },
      ],
    });
    expect(
      prompt({ system: { text: "x", chars: -1 }, history: { messages: -1, chars: 1 } }),
    ).toEqual({
      system: { text: "x", chars: 1 },
      history: null,
      input: [],
    });
    const marked = (sections: unknown) =>
      prompt({
        system: { text: "abcdef", chars: 6, sections },
        input: [{ role: "user", text: "uvwxyz", chars: 6, sections }],
      });
    const withoutMarks = {
      system: { text: "abcdef", chars: 6 },
      history: null,
      input: [{ role: "user", text: "uvwxyz", chars: 6 }],
    };
    const storedMarks = [
      { id: "head", start: 0, extra: 1 },
      { id: "x".repeat(MAX_PROMPT_SECTION_ID_CHARS), start: 3 },
    ];
    const read = marked(storedMarks);
    expect(read?.system?.sections).toEqual([
      { id: "head", start: 0 },
      { id: "x".repeat(MAX_PROMPT_SECTION_ID_CHARS), start: 3 },
    ]);
    expect(read?.input[0].sections).toEqual(read?.system?.sections);
    expect(read?.system?.sections?.[0]).not.toBe(storedMarks[0]);
    const budgeted = prompt({
      input: [
        {
          role: "user",
          text: "u".repeat(MAX_PROMPT_INPUT_CHARS - 2),
          chars: MAX_PROMPT_INPUT_CHARS - 2,
          sections: [
            { id: "a", start: 0 },
            { id: "b", start: 3 },
          ],
        },
        {
          role: "tool",
          text: "wxyz",
          chars: 4,
          sections: [
            { id: "c", start: 0 },
            { id: "d", start: 3 },
          ],
        },
        { role: "tool", text: "q", chars: 1, sections: [{ id: "e", start: 0 }] },
      ],
    })?.input;
    expect(budgeted?.map((message) => message.sections)).toEqual([
      [
        { id: "a", start: 0 },
        { id: "b", start: 3 },
      ],
      undefined,
      undefined,
    ]);
    expect(budgeted?.map((message) => message.text.length)).toEqual([
      MAX_PROMPT_INPUT_CHARS - 2,
      2,
      0,
    ]);
    const full = Array.from({ length: MAX_PROMPT_SECTIONS }, (_, index) => ({
      id: `s${index}`,
      start: index,
    }));
    expect(
      prompt({ system: { text: "a".repeat(100), chars: 100, sections: full } })?.system,
    ).toMatchObject({
      sections: full,
    });
    const badLists: unknown[] = [
      [{ id: "Head", start: 0 }],
      [{ id: "-head", start: 0 }],
      [{ id: "x".repeat(MAX_PROMPT_SECTION_ID_CHARS + 1), start: 0 }],
      [{ id: 5, start: 0 }],
      [{ id: "a", start: 1 }],
      [{ id: "a", start: "0" }],
      [{ id: "a", start: 0.5 }],
      [{ id: "a", start: Number.MAX_SAFE_INTEGER + 1 }],
      [null],
      [
        { id: "a", start: 0 },
        { id: "a", start: 3 },
      ],
      [
        { id: "a", start: 0 },
        { id: "b", start: 3 },
        { id: "c", start: 3 },
      ],
      [
        { id: "a", start: 0 },
        { id: "b", start: 6 },
      ],
      [
        { id: "a", start: 0 },
        { id: "B", start: 3 },
      ],
      [],
      "a",
      { 0: { id: "a", start: 0 }, length: 1 },
    ];
    for (const list of badLists) expect(marked(list)).toEqual(withoutMarks);
    let entriesRead = 0;
    const oversize = Array.from({ length: MAX_PROMPT_SECTIONS + 1 }, () => ({ id: "a", start: 0 }));
    Object.defineProperty(oversize, 0, {
      get() {
        entriesRead += 1;
        return { id: "a", start: 0 };
      },
    });
    expect(marked(oversize)).toEqual(withoutMarks);
    expect(entriesRead).toBe(0);
    const cutSections = [
      { id: "a", start: 0 },
      { id: "b", start: MAX_PROMPT_SYSTEM_CHARS },
    ];
    const cutText = "s".repeat(MAX_PROMPT_SYSTEM_CHARS + 5);
    expect(
      prompt({ system: { text: cutText, chars: cutText.length, sections: cutSections } })?.system,
    ).not.toHaveProperty("sections");
    const swallowed = joinPromptParts(
      [
        { id: "notes", text: "Notes password:" },
        { id: "next", text: "Next heading" },
      ],
      "\n\n",
    );
    const flowed = prompt({
      system: { text: swallowed.text, chars: swallowed.text.length, sections: swallowed.sections },
    })?.system;
    expect(flowed?.text).toBe("Notes password=[redacted] heading");
    expect(flowed).not.toHaveProperty("sections");
    for (const chars of [-5, 1.5, "x"]) {
      expect(prompt({ history: { messages: 2, chars }, input: [] })).toBeNull();
    }
    for (const empty of [undefined, {}, { system: { text: 1 }, input: "x" }, "prompt", [1]]) {
      expect(prompt(empty)).toBeNull();
    }
    const thinking = {
      policyReason: "thinking-selected",
      promptDeltas: [
        { round: 1, toolChoice: "null", messages: [{ role: "user", chars: 1, content: "q" }] },
      ],
    } as never;
    const fromRounds = {
      system: null,
      history: null,
      input: [{ role: "user", text: "q", chars: 1 }],
    };
    const flowPrompt = (overrides: Partial<ContextDiagnostics>) =>
      buildRunFlow(minimalDiagnostics({ thinking, ...overrides })).prompt;
    expect(flowPrompt({})).toEqual(fromRounds);
    expect(flowPrompt({ prompt: { system: { text: "s", chars: 1 } } as never })).toEqual({
      system: { text: "s", chars: 1 },
      history: null,
      input: [],
    });
  });

  it("keeps stage, dependency and run fields of the right type, drops the others and reads every list as records only", () => {
    const research = {
      tokensByStage: [
        {
          stage: "a",
          inputTokens: 1,
          outputTokens: 1,
          requests: 2,
          limitedRequests: 0,
          extractionRequests: 4,
          limitedExtractionRequests: 1,
          startedAt: "t0",
          endedAt: "t1",
        },
        {
          stage: "b",
          inputTokens: 1,
          outputTokens: 1,
          requests: "2",
          limitedRequests: -1,
          extractionRequests: "4",
          limitedExtractionRequests: -1,
          startedAt: 5,
          endedAt: null,
        },
        null,
      ],
      plan: {
        branches: [
          { branchId: "b1", dependsOn: ["x"] },
          { branchId: "b2", dependsOn: "x" },
          { branchId: "b3", dependsOn: ["x", 1] },
        ],
      },
      works: [
        {
          unreadSources: 2,
          runs: [
            {
              attempt: 1,
              startedAt: "t",
              endedAt: "u",
              sessionId: "s",
              runId: "r",
              fetches: 0,
              sources: 5,
              claims: 2,
              quotedClaims: 0,
            },
          ],
        },
        {
          unreadSources: "x",
          runs: [
            {
              attempt: 2,
              startedAt: 3,
              endedAt: {},
              sessionId: 4,
              runId: ["r"],
              fetches: "3",
              sources: -1,
              claims: "2",
              quotedClaims: -1,
            },
          ],
        },
        { unreadSources: -1, runs: null },
      ],
    };

    const report = buildRunFlow(minimalDiagnostics({ deepResearch: research as never }));

    expect(report.deepResearch).toEqual({
      ...research,
      tokensByStage: [research.tokensByStage[0], { stage: "b", inputTokens: 1, outputTokens: 1 }],
      hypotheses: [],
      cycleDecisions: [],
      plan: {
        branches: [{ branchId: "b1", dependsOn: ["x"] }, { branchId: "b2" }, { branchId: "b3" }],
      },
      works: [research.works[0], { runs: [{ attempt: 2 }] }, { runs: [] }],
    });
  });
});

describe("report run data bounds", () => {
  const entries = (count: number, make: (index: number) => object) =>
    Array.from({ length: count }, (_, index) => make(index));
  const bounded = (extra: number) => {
    const research = {
      works: entries(MAX_DIAGNOSTIC_WORKS + extra, (index) => ({
        workId: `w${index}`,
        runs: entries(MAX_DIAGNOSTIC_RUNS_PER_WORK + extra, (run) => ({ attempt: run + 1 })),
      })),
      plan: {
        branches: entries(MAX_DIAGNOSTIC_ENTRIES + extra, (index) => ({ branchId: `${index}` })),
      },
      tokensByStage: entries(MAX_STAGE_ENTRIES + extra, (index) => ({ stage: `${index}` })),
      hypotheses: entries(MAX_DIAGNOSTIC_ENTRIES + extra, (index) => ({
        hypothesisId: `${index}`,
      })),
      cycleDecisions: entries(MAX_DIAGNOSTIC_ENTRIES + extra, (index) => ({ ordinal: index })),
    };
    const saved = buildRunFlow(
      minimalDiagnostics({ deepResearch: research as never }),
    ).deepResearch;
    return {
      lengths: [
        saved?.works.length,
        saved?.plan?.branches.length,
        saved?.tokensByStage?.length,
        saved?.hypotheses.length,
        saved?.cycleDecisions.length,
      ],
      firstWorkRuns: saved?.works[0].runs.map((run) => run.attempt),
    };
  };

  it("keeps exactly as many entries per list as the writer saves, the latest attempts of a work, and cuts the surplus", () => {
    const caps = [
      MAX_DIAGNOSTIC_WORKS,
      MAX_DIAGNOSTIC_ENTRIES,
      MAX_STAGE_ENTRIES,
      MAX_DIAGNOSTIC_ENTRIES,
      MAX_DIAGNOSTIC_ENTRIES,
    ];

    expect(bounded(0).lengths).toEqual(caps);
    expect(bounded(0).firstWorkRuns).toEqual([1, 2, 3, 4, 5, 6]);
    expect(bounded(1).lengths).toEqual(caps);
    expect(bounded(1).firstWorkRuns).toEqual([2, 3, 4, 5, 6, 7]);
  });
});

describe("report quality data", () => {
  const counts = { sourcesFound: 9, sourcesCited: 4, documentsOpened: 3, removedCitations: 1 };
  const verification = { supported: 5, conflicted: 0, unsupported: 1, unresolved: 2 };
  const quality = (value: unknown) =>
    buildRunFlow(minimalDiagnostics({ deepResearch: { quality: value } as never })).deepResearch
      ?.quality;

  it("keeps each quality group only when it is an object of valid counts and bounds the uncited branch list", () => {
    const long = "x".repeat(500);
    const uncited = Array.from({ length: 12 }, (_, index) => ({
      branchId: index === 0 ? long : `b${index}`,
      title: index === 0 ? long : `T${index}`,
    }));

    expect(
      quality({
        report: { ...counts, uncitedBranches: [...uncited, null, { branchId: 3 }] },
        verification: { ...verification, uncoveredObjectives: 2, coveredObjectives: 4 },
      }),
    ).toEqual({
      report: {
        ...counts,
        uncitedBranches: [
          { branchId: `${"x".repeat(199)}…`, title: `${"x".repeat(199)}…` },
          ...uncited.slice(1, 10),
        ],
      },
      verification: { ...verification, uncoveredObjectives: 2, coveredObjectives: 4 },
    });
    expect(
      quality({
        report: { ...counts, sourcesCited: -1 },
        verification: { ...verification, uncoveredObjectives: 0, coveredObjectives: "4" },
      }),
    ).toEqual({
      report: null,
      verification: { ...verification, uncoveredObjectives: 0 },
    });
    expect(quality({ report: [], verification: "x" })).toEqual({
      report: null,
      verification: null,
    });
    expect(quality("x")).toBeUndefined();
    expect(quality(undefined)).toBeUndefined();
  });
});

describe("report sub-agent traces", () => {
  it("defaults to no traces and keeps only the well-typed saved entries and fields", () => {
    const build = (value: unknown) =>
      buildRunFlow(minimalDiagnostics({ subAgentSessions: value as never })).subAgents;
    const run = {
      runId: "r1",
      attempt: 1,
      status: "completed",
      startedAt: "2026-10-26T10:00:00.000Z",
      completedAt: "not a time",
      usage: {
        requestCount: 1,
        modelRounds: 1,
        toolCalls: 1,
        durationMs: 5,
        inputTokens: "9",
        toolCounts: { search_web: 2, broken: "x" },
      },
      droppedEvidence: -4,
      droppedLabels: [3, "kept"],
      steps: [
        { kind: "tool", name: "x", label: 5, round: -1, status: "bogus" },
        { kind: "other" },
        null,
      ],
    };

    const long = "x".repeat(500);
    const heavy = {
      sessionId: "s12",
      description: long,
      runs: Array.from({ length: MAX_TRACE_RUNS + 1 }, (_, index) => ({
        runId: `r${index}`,
        usage: {
          toolCounts: Object.fromEntries(
            Array.from({ length: MAX_TRACE_TOOL_COUNTS + 1 }, (__, key) => [`t${key}`, key]),
          ),
        },
        droppedEvidence: 7,
        droppedLabels: Array.from({ length: MAX_TRACE_DROPPED_LABELS + 1 }, () => long),
        steps: Array.from({ length: MAX_TRACE_STEPS + 1 }, (__, step) => ({
          kind: "tool",
          name: long,
          label: long,
          argsSummary: long,
          message: long,
          failureCode: long,
          round: step,
        })),
      })),
    };
    const light = Array.from({ length: MAX_TRACE_SESSIONS }, (_, index) => ({
      sessionId: `s${index}`,
    }));

    const bounded = build([...light, heavy]);

    expect(bounded.map((trace) => trace.sessionId)).toEqual([
      ...light.slice(1).map((entry) => entry.sessionId),
      "s12",
    ]);
    const kept = bounded.at(-1)!;
    expect(kept.description).toHaveLength(200);
    expect(kept.runs.map((run) => run.runId)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6"]);
    expect(Object.keys(kept.runs[0].usage.toolCounts ?? {})).toHaveLength(MAX_TRACE_TOOL_COUNTS);
    expect(kept.runs[0].droppedEvidence).toBe(7);
    expect(kept.runs[0].droppedLabels).toEqual(
      Array(MAX_TRACE_DROPPED_LABELS).fill("x".repeat(TRACE_DROPPED_LABEL_CHARS)),
    );
    const steps = kept.runs[0].steps;
    expect(steps.map((step) => step.round)).toEqual(
      Array.from({ length: MAX_TRACE_STEPS }, (_, index) => index),
    );
    expect([steps[0].name, steps[0].label, steps[0].argsSummary]).toEqual([
      "x".repeat(TRACE_LABEL_CHARS),
      "x".repeat(TRACE_LABEL_CHARS),
      "x".repeat(TRACE_ARGS_CHARS),
    ]);
    expect([steps[0].message?.length, steps[0].failureCode?.length]).toEqual([200, 80]);
    expect(build(undefined)).toEqual([]);
    expect(build({ sessionId: "s1" })).toEqual([]);
    expect(
      build([
        { sessionId: 4 },
        null,
        { sessionId: "s1", omittedRuns: 3, runs: [{ runId: 3 }, null, run] },
      ]),
    ).toEqual([
      {
        sessionId: "s1",
        description: "",
        status: "",
        omittedRuns: 3,
        runs: [
          {
            runId: "r1",
            attempt: 1,
            status: "completed",
            startedAt: "2026-10-26T10:00:00.000Z",
            completedAt: null,
            usage: {
              requestCount: 1,
              modelRounds: 1,
              toolCalls: 1,
              toolCounts: { search_web: 2 },
              durationMs: 5,
            },
            terminalReason: null,
            evidenceCount: 0,
            droppedLabels: ["kept"],
            steps: [{ kind: "tool", name: "x" }],
            omittedSteps: 0,
          },
        ],
      },
    ]);
  });
});

describe("diagnostic report format helpers", () => {
  it("detects an empty keyword search result", () => {
    const empty = call({
      resultPreview: '{"ok":true,"results":[],"diagnostics":{"hint":"retry with 2-4 keywords"}}',
    });
    expect(isEmptySearchResult(empty)).toBe(true);
    expect(isEmptySearchResult(call({ resultPreview: '{"results":[{"url":"x"}]}' }))).toBe(false);

    expect(
      isEmptySearchResult(call({ name: "fetch_web_page", resultPreview: '"results":[]' })),
    ).toBe(false);
    expect(extractResultHint(empty)).toBe("retry with 2-4 keywords");
  });

  it("aggregates a round's calls into a one-line summary", () => {
    const calls = [
      call({ name: "fetch_web_page" }),
      call({ name: "fetch_web_page" }),
      call({ resultPreview: '"results":[]' }),
      call({ resultPreview: '"results":[]' }),
    ];
    expect(toolCallSummary(calls)).toBe("2× fetch_web_page · 2× search_web ∅");
    expect(toolCallSummary([])).toBe("no tool calls");
    expect(groupToolCalls([call({ status: "failed" })])[0].failed).toBe(1);
  });

  it("auto-expands only noteworthy rounds", () => {
    expect(isNoteworthyRound(round({ toolCalls: [call({ status: "failed" })] }))).toBe(true);
    expect(isNoteworthyRound(round({ toolCalls: [call({ resultPreview: '"results":[]' })] }))).toBe(
      true,
    );
    expect(isNoteworthyRound(round({ hadTextOutput: true }))).toBe(true);
    expect(
      isNoteworthyRound(round({ toolCalls: [call({ resultPreview: '"results":[1]' })] })),
    ).toBe(false);
  });

  it("formats large counts compactly", () => {
    expect(formatCount(999)).toBe("999");
    expect(formatCount(74_499)).toBe("74.5k");
    expect(formatCount(1_048_576)).toBe("1.0M");
  });

  it("shows the cached share of input tokens whenever any input was sent", () => {
    const metrics = (inputTokens: number, cachedInputTokens: number) =>
      headerMetrics(
        metricsReport({
          reasoning: {
            thinkingLoop: {
              totalRounds: 1,
              totalCalls: 2,
              duplicateCalls: 0,
              budgets: null,
              contextAging: { passes: 1, results: 3, savedChars: 24_000 },
            },
            tokens: { inputTokens, outputTokens: 10, reasoningTokens: 5, cachedInputTokens },
          },
          stats: { durationMs: 2_000 },
          findings: { findings: [{ severity: "error", code: "e", affectedSection: "model" }] },
        }),
      );
    const cachedRow = (inputTokens: number, cachedInputTokens: number) =>
      metrics(inputTokens, cachedInputTokens).find(
        (metric) => metric.label === "Cached input tokens",
      );

    expect(cachedRow(200, 50)?.value).toBe("50 (25%)");
    expect(cachedRow(0, 0)).toBeUndefined();
    expect(metrics(200, 50).find((metric) => metric.label === "Total tokens")?.value).toBe(
      "200 / 10 / 5",
    );
    expect(metrics(200, 50).map((metric) => metric.label)).toEqual([
      "Duration",
      "Total tokens",
      "Errors",
      "Cached input tokens",
      "Rounds",
      "Tool calls",
      "Context aging",
    ]);
    expect(metrics(200, 50).find((metric) => metric.label === "Context aging")?.value).toBe(
      "3 results, 24.0k chars saved",
    );
  });

  it("shows context tokens only when a retrieval context was used", () => {
    const contextRow = (usedTokens: number) =>
      headerMetrics(metricsReport({ preflight: { context: { budget: { usedTokens } } } })).find(
        (metric) => metric.label === "Context tokens",
      );

    expect(contextRow(0)).toBeUndefined();
    expect(contextRow(1_500)?.value).toBe("1.5k");
  });

  it("counts branches, distinct sub-agent sessions and searches of a Deep Research run", () => {
    const work = (workId: string, state: string, runner: string, searches: number | null) => ({
      workId,
      kind: "gather",
      state,
      runner,
      runs: [{ searches }, { searches: 2 }],
    });
    const metrics = headerMetrics(
      metricsReport({
        stats: { durationMs: 1_500 },
        deepResearch: {
          works: [
            work("a", "completed", "sub-agent s1", 1),
            work("b", "completed", "sub-agent s1", null),
            work("c", "failed", "sub-agent unknown", 4),
            {
              ...work("d", "completed", "main", 0),
              kind: "test",
              findingChars: 5,
              citationTokens: 0,
            },
          ],
          tokensByStage: [{ stage: "gather", inputTokens: 2_000, outputTokens: 500 }],
        },
      }),
    );
    const value = (label: string) => metrics.find((metric) => metric.label === label)?.value;

    expect(value("Branches")).toBe("2 / 3");
    expect(value("Sessions")).toBe("1");
    expect(value("Searches")).toBe("13");
    expect(value("Total tokens")).toBe("2.0k / 500");
    expect(value("Cached input tokens")).toBeUndefined();
    expect(value("Errors")).toBe("1");
    expect(value("Warnings")).toBe("1");
    expect(value("Duration")).toBe("1.5 s");
    expect(metrics.map((metric) => metric.label)).toEqual([
      "Duration",
      "Total tokens",
      "Errors",
      "Warnings",
      "Branches",
      "Sessions",
      "Searches",
    ]);

    const partial = headerMetrics(
      metricsReport({
        deepResearch: {
          works: [
            { kind: "gather", state: "completed", runner: "main" },
            { kind: "gather", state: "completed", runner: "main", runs: [{}] },
          ],
        },
      }),
    );
    expect(partial.map((metric) => metric.label)).toEqual(["Branches"]);
  });
});

function metricsReport(overrides: Record<string, unknown>): RunFlow {
  return {
    reasoning: {
      thinkingLoop: null,
      tokens: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0 },
    },
    stats: { durationMs: 0 },
    preflight: { context: { budget: { usedTokens: 0 } } },
    ...overrides,
  } as unknown as RunFlow;
}

function markup(node: ReportNode | null): string {
  return node ? emitHtml([node]) : "";
}

describe("web source selection rendering", () => {
  const selection = {
    mode: "thinking",
    deadlineMs: 8_000,
    perSourceLimit: 5,
    mergedLimit: 12,
    deadlineExceeded: true,
    cancelled: false,
    intent: "news",
    intentOrigin: "model",
    intentReason: "question asks for recent events",
    language: "ru",
    stage: "refine",
    waves: 1,
    sources: [
      {
        sourceId: "tavily",
        label: "Tavily",
        activation: "always",
        outcome: "queried",
        queryOrder: 2,
        wave: 1,
        requests: 4,
        returnedResults: 7,
        promptResults: 3,
        durationMs: 1_500,
      },
      {
        sourceId: "exa",
        label: "Exa",
        activation: "auto",
        outcome: "not-needed",
        queryOrder: 3,
        wave: 2,
        reason: "enough results from earlier sources",
      },
      {
        sourceId: "hn",
        label: "Hacker News",
        activation: "auto",
        outcome: "intent-filtered",
        reason: "no signal for intent: news",
      },
      {
        sourceId: "arxiv",
        label: "arXiv",
        activation: "auto",
        outcome: "health-skipped",
        queryOrder: 1,
        reason: "circuit open",
      },
    ],
  } satisfies WebSourceSelectionDiagnostics;

  it("renders limits, deadline state, intent and every source outcome", () => {
    const html = markup(webSourceSelectionNode(selection));

    expect(html).toContain("Web source selection");
    expect(html).toContain("thinking");
    expect(html).toContain("Per-source limit");
    expect(html).toContain(">5<");
    expect(html).toContain("Merged limit");
    expect(html).toContain(">12<");
    expect(html).toContain("8.0 s");
    expect(html).toContain("exceeded");
    expect(html).toContain("news");
    expect(html).toContain("model");
    expect(html).toContain("question asks for recent events");
    expect(html).toContain("Tavily");
    expect(html).toContain("queried");
    expect(html).toContain("health-skipped");
    expect(html).toContain("intent-filtered");
    expect(html).toContain("no signal for intent: news");
    expect(html).toContain("1.5 s");
    expect(html.indexOf("arXiv")).toBeLessThan(html.indexOf("Tavily"));
    expect(html.indexOf("Tavily")).toBeLessThan(html.indexOf("Hacker News"));
    expect(html).toContain("Stage");
    expect(html).toContain("refine");
    expect(html).toContain("Waves run");
    expect(rowTexts(webSourceSelectionNode(selection)).map((row) => row.slice(0, 3))).toEqual([
      ["#", "Wave", "Source"],
      ["1", "—", "arXiv"],
      ["2", "1", "Tavily"],
      ["3", "2", "Exa"],
      ["—", "—", "Hacker News"],
    ]);
    expect(rowTexts(webSourceSelectionNode(selection))[3]).toContain("not-needed");
    expect(rowTexts(webSourceSelectionNode(selection)).map((row) => row[6])).toEqual([
      "Requests",
      "—",
      "4",
      "—",
      "—",
    ]);
    const unreadable = webSourceSelectionNode({
      ...selection,
      stage: "<img>" as never,
      waves: -1,
      sources: [{ ...selection.sources[0], wave: "<img>" as never, requests: -1 }],
    });
    expect(markup(unreadable)).not.toContain("Stage");
    expect(markup(unreadable)).not.toContain("Waves run");
    expect(rowTexts(unreadable)[1].slice(0, 3)).toEqual(["2", "—", "Tavily"]);
    expect(rowTexts(unreadable)[1][6]).toBe("—");
  });

  it("renders the provider request line and table, and nothing for absent counts", () => {
    const totals = {
      searches: 2,
      requests: 5,
      failed: 1,
      cached: 3,
      uniqueUrls: 9,
      bySource: {
        brave: { requests: 3, failed: 1, cached: 0 },
        exa: { requests: 2, failed: 0, cached: 3 },
      },
    };
    const rendered = (diagnostics: ContextDiagnostics) =>
      webNodes(buildRunFlow(diagnostics))
        .map((node) => markup(node))
        .join("");
    const instant = rendered(
      minimalDiagnostics({
        web: {
          originalQuestion: "q",
          queryStrategy: "direct",
          queries: [],
          requests: [],
          results: [],
          finalPrompt: { includedChunkIds: [], usedTokens: 0 },
          providerRequests: totals,
        },
      }),
    );
    const thinking = rendered(minimalDiagnostics({ webRequests: totals }));
    const line = markup(
      webSourceSelectionNode({ ...selection, requests: 4, cached: 1, newResults: 2 }),
    );
    const table = markup(webRequestsNode(totals));

    expect(line).toContain("Provider requests");
    expect(line).toContain("4 (from cache 1, new results 2)");
    expect(markup(webSourceSelectionNode(selection))).not.toContain("Provider requests");
    expect(table).toContain("From cache");
    expect(rowTexts(webRequestsNode(totals))).toEqual([
      ["Source", "Requests", "Failed", "From cache"],
      ["brave", "3", "1", "0"],
      ["exa", "2", "0", "3"],
      ["Total", "5", "1", "3"],
    ]);
    expect(plainText(webRequestsNode(totals)!)).toContain("Searches2");
    expect(table).toContain(">9<");
    const hostile = webRequestsNode({
      ...totals,
      bySource: {
        "<img src=x>": { requests: -4, failed: 0, cached: 0 },
        ...Object.fromEntries(
          Array.from({ length: MAX_TRACED_WEB_SOURCES }, (_, i) => [
            `s${i}`,
            { requests: 1, failed: 0, cached: 0 },
          ]),
        ),
      },
    });
    expect(rowTexts(hostile)).toHaveLength(MAX_TRACED_WEB_SOURCES + 2);
    expect(rowTexts(hostile)[1]).toEqual(["<img src=x>", "0", "0", "0"]);
    expect(markup(hostile)).toContain(
      `${MAX_TRACED_WEB_SOURCES} of ${MAX_TRACED_WEB_SOURCES + 1} sources shown`,
    );
    expect(markup(hostile)).not.toContain("<img");
    expect(instant).toContain("Total");
    expect(thinking).toContain("Total");
    expect(rendered(minimalDiagnostics())).toBe("");
    expect(webRequestsNode(undefined)).toBeNull();
  });

  it("renders nothing when the run carries no source selection", () => {
    expect(webSourceSelectionNode(undefined)).toBeNull();
    expect(webSourceSelectionNode(null)).toBeNull();
  });

  it("renders one block per Thinking search, labelled with its query", () => {
    const html = markup(
      webSourceSelectionsNode([
        { ...selection, query: "recent AI news" },
        { ...selection, query: "arxiv retrieval augmentation", intent: "academic" },
      ]),
    );

    expect(html).toContain("Web search 1 of 2");
    expect(html).toContain("Web search 2 of 2");
    expect(html).toContain('<span class="dr-panel-suffix">recent AI news</span>');
    expect(html).toContain("recent AI news");
    expect(html).toContain("arxiv retrieval augmentation");
    expect(html.indexOf("recent AI news")).toBeLessThan(
      html.indexOf("arxiv retrieval augmentation"),
    );
  });

  it("notes how many Thinking searches were left untraced", () => {
    const html = markup(webSourceSelectionsNode([{ ...selection, query: "q" }], 4));
    expect(html).toContain("1 of 5 searches traced");
    expect(markup(webSourceSelectionsNode([{ ...selection, query: "q" }]))).not.toContain(
      "searches traced",
    );
  });

  it("renders nothing for an empty or missing Thinking selection list", () => {
    expect(webSourceSelectionsNode([])).toBeNull();
    expect(webSourceSelectionsNode(undefined)).toBeNull();
    expect(webSourceSelectionsNode(null)).toBeNull();
    expect(webSourceSelectionsNode("x" as never)).toBeNull();
  });

  it("draws at most the traced number of searches and sources the writer saves and counts the rest as untraced", () => {
    const withSources = (count: number) => ({
      ...selection,
      sources: Array.from({ length: count }, (_, index) => ({
        ...selection.sources[0],
        sourceId: `src-${index}`,
        queryOrder: index,
      })),
    });
    const rowsOf = (node: ReportNode | null) => markup(node).match(/<tr>/g)?.length;
    const searches = (count: number) =>
      markup(webSourceSelectionsNode(Array.from({ length: count }, () => withSources(1))));

    expect(rowsOf(webSourceSelectionNode(withSources(MAX_TRACED_WEB_SOURCES)))).toBe(
      MAX_TRACED_WEB_SOURCES + 1,
    );
    expect(rowsOf(webSourceSelectionNode(withSources(MAX_TRACED_WEB_SOURCES + 1)))).toBe(
      MAX_TRACED_WEB_SOURCES + 1,
    );
    expect(searches(MAX_TRACED_WEB_SEARCHES).match(/Web search \d+ of/g)).toHaveLength(
      MAX_TRACED_WEB_SEARCHES,
    );
    expect(searches(MAX_TRACED_WEB_SEARCHES)).not.toContain("searches traced");
    const surplus = searches(MAX_TRACED_WEB_SEARCHES + 1);
    expect(surplus.match(/Web search \d+ of/g)).toHaveLength(MAX_TRACED_WEB_SEARCHES);
    expect(surplus).toContain(
      `${MAX_TRACED_WEB_SEARCHES} of ${MAX_TRACED_WEB_SEARCHES + 1} searches traced`,
    );
  });

  it("carries Thinking selections into the request section", () => {
    const section = buildRequestSection({
      webSourceSelections: [{ ...selection, query: "q" }],
    } as unknown as ContextDiagnostics);
    expect(section.webSourceSelections).toHaveLength(1);
    expect(buildRequestSection({} as ContextDiagnostics).webSourceSelections).toBeNull();
    expect(buildRequestSection({} as ContextDiagnostics).webRequests).toBeNull();
  });

  it("carries source selection into the request section and omits it when absent", () => {
    const withSelection = buildRequestSection({
      web: { results: [], queries: [], sourceSelection: selection },
    } as unknown as ContextDiagnostics);
    expect(withSelection.webSourceSelection).toEqual(selection);

    const without = buildRequestSection({
      web: { results: [], queries: [] },
    } as unknown as ContextDiagnostics);
    expect(without.webSourceSelection).toBeNull();
    expect(buildRequestSection({} as ContextDiagnostics).webSourceSelection).toBeNull();
  });
});

describe("header token metrics with child requests", () => {
  it("shows the run total of input and output tokens and marks reasoning and cached figures as the main loop's", () => {
    const report = {
      reasoning: {
        tokens: { inputTokens: 100, outputTokens: 10, reasoningTokens: 7, cachedInputTokens: 50 },
      },
      usage: { inputTokens: 400, outputTokens: 40 },
    } as unknown as RunFlow;

    const metrics = headerMetrics(report);

    expect(metrics).toEqual([
      { label: "Total tokens", value: "400 / 40" },
      { label: "Reasoning tokens (main loop)", value: "7" },
      { label: "Cached input tokens (main loop)", value: "50 (50%)" },
    ]);
  });
});
