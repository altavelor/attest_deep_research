import {
  AnswerDiagnostics,
  ContextDiagnostics,
  DeepResearchChildRunDiagnostic,
  DeepResearchDiagnostics,
  DeepResearchQuality,
  DeepResearchWorkDiagnostic,
  RunUsageDiagnostics,
  SubAgentRunTrace,
  SubAgentSessionTrace,
  SubAgentStepTrace,
} from "@core/diagnostics";
import type { RunSettingsSnapshot } from "@core/diagnosticsSettingsTypes";
import { buildDiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/build";
import { DiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/types";

export function minimalDiagnostics(
  overrides: Partial<ContextDiagnostics> = {},
): ContextDiagnostics {
  return {
    contextMode: "include",
    explicitSources: [],
    mentionSources: [],
    activeSources: [],
    graph: {
      enabled: false,
      source: "none",
      depth: 0,
      rootPaths: [],
      included: [],
      dropped: [],
      unresolved: [],
      limits: {
        maxForwardLinksPerRoot: 0,
        maxEmbedsPerRoot: 0,
        maxBacklinksPerRoot: 0,
        maxGraphCandidatesTotal: 0,
      },
    },
    retrieval: {
      queryVariants: [],
      includedChunkIds: [],
      droppedChunkIds: [],
      filteredSourcePaths: [],
    },
    budget: { usedTokens: 0, groups: [] },
    tools: [],
    warnings: [],
    ...overrides,
  };
}

/** Builds a report with a finding, a traced tool round, a Deep Research block and stream internals, all carrying the given text. */
export function reportWithEverySection(text: string): DiagnosticReportV3 {
  const report = buildDiagnosticReportV3(
    minimalDiagnostics({
      question: text,
      executionStrategy: "thinking",
      thinking: {
        policyReason: "thinking-eligible",
        requiredTools: [],
        satisfiedTools: [],
        repairedTools: [],
        rounds: 1,
        totalCalls: 1,
        duplicateCalls: 0,
        duplicatedCost: false,
        fallbackReason: text,
      },
      stream: {
        protocol: "chat-completions",
        protocolSource: "profile",
        observedDialects: [],
        frameCount: 1,
        malformedFrameCount: 0,
        ignoredEventCount: 0,
        reasoningDeltaCount: 0,
        textDeltaCount: 1,
        toolDeltaCount: 0,
        synthesizedStartCount: 0,
        synthesizedEndCount: 0,
        aliasConflictCount: 0,
        terminalEventObserved: true,
        doneMarkerObserved: true,
        warnings: [],
      },
    }),
  );
  const mutable = report as unknown as {
    findings: { findings: { detail: string }[] };
    reasoning: Record<string, unknown>;
    deepResearch: unknown;
  };
  mutable.findings.findings[0].detail = text;
  mutable.reasoning.thinkingLoop = {
    rounds: [
      {
        round: 1,
        phase: "research",
        toolCalls: [{ name: "search_web", arguments: { query: text }, status: "success" }],
        reasoningSegments: [],
        hadTextOutput: false,
      },
    ],
    stopReasons: [],
  };
  mutable.deepResearch = {
    researchId: "r-1",
    turnKind: "continue",
    phaseBefore: null,
    phaseAfter: null,
    terminalReason: null,
    stopReason: null,
    plan: null,
    budget: null,
    works: [],
    omittedWorks: 0,
    hypotheses: [],
    cycleDecisions: [],
  };
  return report;
}

export function researchRun(
  overrides: Partial<DeepResearchChildRunDiagnostic> = {},
): DeepResearchChildRunDiagnostic {
  return {
    attempt: 1,
    path: "sub-agent",
    rounds: 1,
    searches: 1,
    evidenceItems: 1,
    allocatedRounds: 3,
    allocatedSearches: 3,
    ...overrides,
  };
}

export function researchWork(
  overrides: Partial<DeepResearchWorkDiagnostic> = {},
): DeepResearchWorkDiagnostic {
  return {
    workId: "w-1",
    kind: "gather",
    branchId: "b-1",
    runner: "main",
    state: "completed",
    terminalReason: null,
    attempts: 1,
    findingChars: 10,
    citationTokens: 1,
    partial: false,
    runs: [],
    ...overrides,
  };
}

export function researchDiagnostics(
  overrides: Partial<DeepResearchDiagnostics> = {},
): DeepResearchDiagnostics {
  return {
    researchId: "r-1",
    turnKind: "continue",
    phaseBefore: null,
    phaseAfter: null,
    terminalReason: null,
    stopReason: null,
    plan: null,
    budget: null,
    works: [],
    omittedWorks: 0,
    hypotheses: [],
    cycleDecisions: [],
    ...overrides,
  };
}

export const RECORDED_SETTINGS: RunSettingsSnapshot = {
  runMode: "deep-research",
  chatModelProfileId: "model-1",
  searchMode: "indexOnly",
  contextMode: "include",
  researchMode: "deep-research",
  researchDepth: "balanced",
};

/** Builds the report of a Deep Research run from the given research block fields. */
export function researchReport(
  overrides: Partial<DeepResearchDiagnostics> = {},
): DiagnosticReportV3 {
  return buildDiagnosticReportV3(
    minimalDiagnostics({
      settings: RECORDED_SETTINGS,
      deepResearch: researchDiagnostics(overrides),
    }),
  );
}

export function isoAt(seconds: number): string {
  return new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
}

export function timeSpanBetween(startSeconds: number, endSeconds: number) {
  return { startedAt: isoAt(startSeconds), endedAt: isoAt(endSeconds) };
}

/** Builds a Deep Research report with two branches (the second depends on the first, one failed) and two stages, with or without recorded times. */
export function twoBranchReport(timed: boolean): DiagnosticReportV3 {
  const span = (start: number, end: number) => (timed ? timeSpanBetween(start, end) : {});
  const stageCounts = timed ? { requests: 4, limitedRequests: 1 } : {};
  return researchReport({
    omittedWorks: 2,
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
        },
        {
          branchId: "b-2",
          title: "Limits",
          sourceScope: "indexOnly",
          enabled: true,
          priority: "optional",
          dependsOn: timed ? ["b-1"] : undefined,
        },
      ],
    },
    tokensByStage: [
      { stage: "gather", inputTokens: 900, outputTokens: 100, ...stageCounts, ...span(0, 20) },
      { stage: "writing", inputTokens: 40, outputTokens: 9, ...span(20, 30) },
    ],
    works: [
      researchWork({
        workId: "w-1",
        runner: "sub-agent s-1",
        runs: [researchRun({ tools: { search_web: 2 }, sessionId: "s-1", ...span(0, 10) })],
      }),
      researchWork({
        workId: "w-2",
        branchId: "b-2",
        state: "failed",
        terminalReason: "out of searches",
        runs: [researchRun({ error: "timeout <b>", ...span(10, 20) })],
      }),
    ],
  });
}

export function traceStep(overrides: Partial<SubAgentStepTrace> = {}): SubAgentStepTrace {
  return {
    kind: "tool",
    name: "search_web",
    label: "Search",
    round: 1,
    status: "complete",
    ...overrides,
  };
}

export function sessionTrace(
  sessionId: string,
  steps: SubAgentStepTrace[] = [],
  run: Partial<SubAgentRunTrace> = {},
): SubAgentSessionTrace {
  return {
    sessionId,
    description: `Task ${sessionId}`,
    status: "ready",
    runs: [
      {
        runId: "r-1",
        attempt: 1,
        status: "completed",
        startedAt: isoAt(0),
        completedAt: isoAt(2),
        usage: { requestCount: 1, modelRounds: 1, toolCalls: 0, durationMs: 2000 },
        terminalReason: null,
        evidenceCount: 2,
        steps,
        omittedSteps: 0,
        ...run,
      },
    ],
    omittedRuns: 0,
  };
}

/** Builds a gather work of a branch whose attempts carry the given run fields. */
export function gatherWork(
  branchId: string,
  runs: Partial<DeepResearchChildRunDiagnostic>[],
  overrides: Partial<DeepResearchWorkDiagnostic> = {},
): DeepResearchWorkDiagnostic {
  return researchWork({
    workId: `w-${branchId}`,
    branchId,
    runner: `sub-agent s-${branchId}`,
    runs: runs.map((run) => researchRun({ sessionId: `s-${branchId}`, ...run })),
    ...overrides,
  });
}

/** Builds the saved trace of a branch's session with one run per given import summary. */
export function branchTrace(
  branchId: string,
  ...runs: Partial<SubAgentRunTrace>[]
): SubAgentSessionTrace {
  const base = sessionTrace(`s-${branchId}`);
  return {
    ...base,
    branchId,
    runs: runs.map((run, index) => ({ ...base.runs[0], runId: `r-${index + 1}`, ...run })),
  };
}

/** Builds the answer statistics of a final text with the given citation coverage and density. */
export function answerStats(sentenceCoverage: number, per100Words: number): AnswerDiagnostics {
  return {
    characters: 100,
    words: 20,
    sentences: 4,
    citations: {
      occurrences: 1,
      uniqueLabels: 1,
      per100Words,
      sentenceCoverage,
      maxLabelsPerSentence: 1,
      byLabel: {},
      uncitedPromptSourceIds: [],
      collapsedOccurrences: 0,
      verificationRan: true,
      unknownCitationIds: [],
      unverifiedCitations: [],
    },
  };
}

export interface QualityReportParts {
  works?: DeepResearchWorkDiagnostic[];
  traces?: SubAgentSessionTrace[];
  quality?: DeepResearchQuality;
  stages?: DeepResearchDiagnostics["tokensByStage"];
  answer?: AnswerDiagnostics;
  usage?: RunUsageDiagnostics;
}

/** Builds the report of a Deep Research run from works, saved traces, quality counts, stages, answer statistics and run usage. */
export function qualityReport(parts: QualityReportParts = {}): DiagnosticReportV3 {
  return buildDiagnosticReportV3(
    minimalDiagnostics({
      executionStrategy: "deep-research",
      toolCapabilities: {
        calls: true,
        choiceRequired: false,
        choiceSpecific: false,
        parallelCalls: false,
      },
      deepResearch: researchDiagnostics({
        works: parts.works ?? [],
        ...(parts.quality ? { quality: parts.quality } : {}),
        ...(parts.stages ? { tokensByStage: parts.stages } : {}),
      }),
      ...(parts.traces ? { subAgentSessions: parts.traces } : {}),
      ...(parts.answer ? { answer: parts.answer } : {}),
      ...(parts.usage ? { usage: parts.usage } : {}),
    }),
  );
}

export const FOREIGN_NODE = { tag: "div", cls: "x", attrs: { id: "app" }, children: [] };

/** Builds the report of a saved chat whose pass-through fields hold an array, an object or a boolean where text belongs. */
export function wrongTypedReport(): DiagnosticReportV3 {
  const wrong = [["x"], FOREIGN_NODE, true];
  const [asArray, asObject, asBoolean] = wrong;
  const source = {
    sourceId: asObject,
    label: asArray,
    activation: asBoolean,
    outcome: asObject,
    reason: asArray,
  };
  const selection = (sources: unknown) => ({
    mode: asBoolean,
    deadlineMs: asArray,
    perSourceLimit: asObject,
    query: asArray,
    intent: asObject,
    language: asBoolean,
    sources,
  });
  const research = {
    ...researchDiagnostics({
      terminalReason: asObject as never,
      phaseAfter: "failed",
      plan: {
        revision: 1,
        preset: "thorough",
        limits: {},
        branches: [
          { branchId: asArray, title: asObject, sourceScope: asBoolean, enabled: true },
        ] as never,
      },
      works: [
        researchWork({
          workId: asObject as never,
          terminalReason: asArray as never,
          state: "failed",
          runs: [researchRun({ error: asObject as never })],
        }),
      ],
      hypotheses: [{ hypothesisId: asObject, status: asBoolean }] as never,
    }),
  };
  return buildDiagnosticReportV3(
    minimalDiagnostics({
      question: asArray as never,
      executionStrategy: asObject as never,
      webSourceSelections: [
        selection([source, null]),
        selection(undefined),
        selection("x"),
        5,
      ] as never,
      deepResearch: research,
    }),
  );
}

/** Builds the report of a Deep Research run with every data group recorded: times, funnel, traces, citation integrity, verification, usage and failures that link into the page. */
export function fullResearchReport(): DiagnosticReportV3 {
  const branch = (branchId: string, title: string, dependsOn?: string[]) => ({
    branchId,
    title,
    sourceScope: "webOnly",
    enabled: true,
    priority: "required",
    ...(dependsOn ? { dependsOn } : {}),
  });
  return buildDiagnosticReportV3(
    minimalDiagnostics({
      settings: RECORDED_SETTINGS,
      question: "Compare the plans",
      executionStrategy: "deep-research",
      toolCapabilities: {
        calls: true,
        choiceRequired: false,
        choiceSpecific: false,
        parallelCalls: false,
      },
      answer: answerStats(80, 5),
      usage: { inputTokens: 3000, outputTokens: 400, requests: 5, limitedRequests: 1 },
      subAgentSessions: [
        branchTrace(
          "b-1",
          { admittedEvidence: 8, droppedEvidence: 3, unavailableCitations: 1 },
          { admittedEvidence: 2, droppedEvidence: 0, unavailableCitations: 0 },
        ),
        branchTrace("b-2", { admittedEvidence: 5, droppedEvidence: 1, unavailableCitations: 0 }),
        sessionTrace("s-9", [traceStep()]),
      ],
      deepResearch: researchDiagnostics({
        phaseAfter: "failed",
        terminalReason: "out of budget",
        plan: {
          revision: 1,
          preset: "thorough",
          limits: {},
          branches: [branch("b-1", "Pricing"), branch("b-2", "Limits", ["b-1"])],
        },
        tokensByStage: [
          {
            stage: "gathering",
            inputTokens: 2900,
            outputTokens: 300,
            requests: 4,
            limitedRequests: 1,
            ...timeSpanBetween(0, 20),
          },
          {
            stage: "writing",
            inputTokens: 100,
            outputTokens: 100,
            requests: 1,
            limitedRequests: 0,
            ...timeSpanBetween(20, 30),
          },
        ],
        works: [
          gatherWork(
            "b-1",
            [
              { fetches: 2, sources: 6, ...timeSpanBetween(0, 10) },
              { fetches: 1, sources: 2, ...timeSpanBetween(10, 12) },
            ],
            { citationTokens: 3, unreadSources: 2 },
          ),
          gatherWork("b-2", [{ fetches: 2, sources: 5, ...timeSpanBetween(12, 20) }], {
            state: "failed",
            terminalReason: "out of searches",
            citationTokens: 1,
          }),
        ],
        quality: {
          report: {
            sourcesFound: 16,
            sourcesCited: 4,
            documentsOpened: 7,
            removedCitations: 2,
            uncitedBranches: [],
          },
          verification: {
            supported: 5,
            conflicted: 0,
            unsupported: 1,
            unresolved: 2,
            uncoveredObjectives: 1,
            coveredObjectives: 3,
          },
        },
      }),
    }),
  );
}
