import {
  ContextDiagnostics,
  DeepResearchChildRunDiagnostic,
  DeepResearchDiagnostics,
  DeepResearchWorkDiagnostic,
} from "@core/diagnostics";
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

/** Builds the report of a Deep Research run from the given research block fields. */
export function researchReport(
  overrides: Partial<DeepResearchDiagnostics> = {},
): DiagnosticReportV3 {
  return buildDiagnosticReportV3(
    minimalDiagnostics({ deepResearch: researchDiagnostics(overrides) }),
  );
}
