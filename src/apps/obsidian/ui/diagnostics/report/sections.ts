import { ContextDiagnostics } from "@core/diagnostics";
import type { McpDiagnostics } from "@core/mcp";
import { summarizeSubAgentTelemetry } from "@core/research";
import { Rec, countOf, listOf, recordsOf, textOf } from "./rowReaders";
import {
  ThinkingLoopRound,
  RankedChunkRow,
  AnswerSection,
  ModelSection,
  PreflightSection,
  ReasoningSection,
  RequestSection,
  StatsSection,
} from "./types";

export function buildModelSection(d: ContextDiagnostics): ModelSection {
  const thinking = d.thinking;
  const provenance: Record<string, string> = {};
  const recordedProvenance = d.capabilityProvenance ?? thinking?.capabilityProvenance;
  if (recordedProvenance) {
    Object.assign(provenance, recordedProvenance);
  }

  return {
    name: d.modelName ?? "",
    apiFormat: d.modelApiFormat ?? null,
    executionStrategy: d.executionStrategy ?? "unknown",
    toolCapabilities: {
      calls: d.toolCapabilities?.calls ?? false,
      choiceRequired: d.toolCapabilities?.choiceRequired ?? false,
      choiceSpecific: d.toolCapabilities?.choiceSpecific ?? false,
      parallelCalls: d.toolCapabilities?.parallelCalls ?? false,
      provenance,
      probe: d.probeAudit
        ? {
            ranAt: d.probeAudit.ranAt,
            modelName: d.probeAudit.modelName,
            apiFormat: d.probeAudit.apiFormat,
            results: d.probeAudit.results,
            rawCapabilities: d.probeAudit.rawCapabilities,
          }
        : null,
    },
    reasoning: d.reasoning
      ? {
          protocol: d.reasoning.protocol,
          capabilitySource: d.reasoning.capabilitySource ?? null,
          configuredEffort: d.reasoning.configuredEffort ?? null,
          summaryRequested: d.reasoning.summaryRequested,
          summaryAvailable: d.reasoning.summaryAvailable,
        }
      : null,
  };
}

export function buildPreflightSection(d: ContextDiagnostics): PreflightSection {
  const budget = d.budget ?? { usedTokens: 0, groups: [] };
  const limit = budget.limitTokens ?? null;
  const used = budget.usedTokens;

  const allSources = [
    ...(d.explicitSources ?? []),
    ...(d.mentionSources ?? []),
    ...(d.activeSources ?? []),
  ];

  return {
    index: d.index
      ? {
          status: d.index.status,
          available: d.index.available,
          isStale: d.index.isStale ?? false,
          indexedFiles: d.index.indexedFiles ?? 0,
          ...(d.index.errorMessage ? { errorMessage: d.index.errorMessage } : {}),
        }
      : null,
    indexDescription: d.indexDescription ? { ...d.indexDescription } : null,
    context: {
      mode: d.contextMode ?? "include",
      sources: allSources,
      graph: d.graph ?? {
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
      budget: {
        limitTokens: limit,
        reservedOutputTokens: budget.reservedOutputTokens ?? null,
        usedTokens: used,
        utilizationPct:
          limit !== null && limit > 0 ? Math.round((used / limit) * 100 * 10) / 10 : null,
        groups: budget.groups,
      },
    },
    warnings: d.warnings ?? [],
  };
}

function textsOf(value: unknown): string[] {
  return listOf(value).filter((entry): entry is string => typeof entry === "string");
}

function rankedChunk(chunk: Rec): RankedChunkRow {
  const score = chunk.score;
  const reason = textOf(chunk.reason);
  const dropReason = textOf(chunk.dropReason);
  return {
    id: textOf(chunk.id) ?? "",
    path: textOf(chunk.path) ?? "",
    rank: countOf(chunk.rank) ?? 0,
    ...(typeof score === "number" && Number.isFinite(score) ? { score } : {}),
    status: textOf(chunk.status) ?? "unknown",
    ...(reason ? { reason } : {}),
    ...(dropReason ? { dropReason } : {}),
  };
}

export function buildRequestSection(d: ContextDiagnostics): RequestSection {
  const thinking = d.thinking;
  const policyReason =
    thinking?.policyReason ?? (d.executionStrategy === "instant" ? "instant-selected" : "unknown");
  const retrieval = d.retrieval ?? {
    queryVariants: [],
    includedChunkIds: [],
    droppedChunkIds: [],
    filteredSourcePaths: [],
  };
  const rankedChunks = recordsOf(retrieval.rankedChunks).map(rankedChunk);
  const scores = rankedChunks.flatMap((chunk) => (chunk.score === undefined ? [] : [chunk.score]));
  const scoreStats =
    scores.length > 0
      ? {
          min: Math.min(...scores),
          max: Math.max(...scores),
          avg: scores.reduce((sum, value) => sum + value, 0) / scores.length,
        }
      : null;

  return {
    searchMode: d.searchMode ?? "unknown",
    thinkingPolicy: {
      policyReason,
      requiredTools: thinking?.requiredTools ?? [],
      bootstrapChoice: thinking?.bootstrapChoice ?? null,
    },
    retrieval: {
      queryVariants: textsOf(retrieval.queryVariants),
      filteredSourcePaths: textsOf(retrieval.filteredSourcePaths),
      rankedChunks,
      includedChunkIds: textsOf(retrieval.includedChunkIds),
      droppedChunkIds: textsOf(retrieval.droppedChunkIds),
      scoreStats,
    },
    web: d.web ?? null,
    webSourceSelection: d.web?.sourceSelection ?? null,
    webSourceSelections: d.webSourceSelections ?? null,
    omittedWebSourceSelections: d.omittedWebSourceSelections ?? 0,
    webRequests: d.webRequests ?? null,
    evidencePlanner: d.evidencePlanner ?? null,
  };
}

export function buildReasoningSection(d: ContextDiagnostics): ReasoningSection {
  const thinking = d.thinking;
  const tools = d.tools ?? [];

  let rounds: ThinkingLoopRound[] = [];
  if (thinking && thinking.phases && thinking.phases.length > 0) {
    const segments = thinking.reasoningSegments ?? [];
    const promptDeltas = thinking.promptDeltas ?? [];
    rounds = thinking.phases.map((phase, index) => {
      const roundNumber = index + 1;
      const roundCalls = tools.filter((t) => t.round === roundNumber);
      const roundSegments = segments
        .filter((segment) => segment.round === roundNumber)
        .map((segment) => ({ segmentId: segment.segmentId, chars: segment.chars }));
      return {
        round: roundNumber,
        phase,
        promptDelta: promptDeltas.find((delta) => delta.round === roundNumber) ?? null,
        toolCalls: roundCalls,
        reasoningSegments: roundSegments,
        hadTextOutput: roundCalls.length === 0,
        classification: null,
      };
    });
  }

  const subAgentTelemetry = {
    ...summarizeSubAgentTelemetry(tools),
    ...(thinking?.subAgents ? { subAgents: thinking.subAgents } : {}),
    ...(thinking?.mapSources ? { mapSources: thinking.mapSources } : {}),
  };

  return {
    attempts: (d.attempts ?? []).map((a) => ({
      attempt: a.attempt,
      protocol: a.protocol,
      status: a.status,
      outputEmitted: a.outputEmitted,
      ...(a.errorCode ? { errorCode: a.errorCode } : {}),
      ...(a.fallbackDecision ? { fallbackDecision: a.fallbackDecision } : {}),
    })),
    stream: d.stream ?? null,
    thinkingLoop: thinking
      ? {
          totalRounds: Math.max(
            thinking.rounds,
            new Set(tools.map((t) => t.round).filter((r): r is number => r !== undefined)).size,
          ),
          totalCalls: Math.max(thinking.totalCalls, tools.length),
          duplicateCalls: thinking.duplicateCalls,
          satisfiedTools: thinking.satisfiedTools,
          repairedTools: thinking.repairedTools,
          ...(thinking.fallbackReason ? { fallbackReason: thinking.fallbackReason } : {}),
          ...(thinking.finalAnswerSource ? { finalAnswerSource: thinking.finalAnswerSource } : {}),
          stopReasons: thinking.stopReasons ?? [],
          budgets: thinking.budgets ?? null,
          ...(subAgentTelemetry.subAgents ? { subAgents: subAgentTelemetry.subAgents } : {}),
          ...(subAgentTelemetry.mapSources ? { mapSources: subAgentTelemetry.mapSources } : {}),
          ...(thinking.contextAging ? { contextAging: thinking.contextAging } : {}),
          rounds,
        }
      : null,
    tokens: d.reasoning
      ? {
          inputTokens: d.reasoning.inputTokens,
          outputTokens: d.reasoning.outputTokens,
          reasoningTokens: d.reasoning.reasoningTokens,
          cachedInputTokens: d.reasoning.cachedInputTokens,
        }
      : { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0 },
    reasoningItemCount: d.reasoning?.reasoningItemCount ?? 0,
    continuationRounds: d.reasoning?.continuationRounds ?? 0,
  };
}

export function buildAnswerSection(d: ContextDiagnostics): AnswerSection {
  return {
    projection: d.projection ?? null,
    delivery: d.delivery ?? null,
    unknownCitationIds:
      d.answer?.citations.unknownCitationIds ?? d.thinking?.unknownCitationIds ?? [],
    unverifiedCitations:
      d.answer?.citations.unverifiedCitations ?? d.thinking?.unverifiedCitations ?? [],
    stats: d.answer ?? null,
  };
}

export function buildStatsSection(d: ContextDiagnostics): StatsSection {
  const run = d.run;
  if (!run) {
    return {
      runId: "",
      answerId: "",
      status: "unknown",
      startedAt: "",
      durationMs: 0,
      lastPhase: "",
      timeline: [],
    };
  }
  return {
    runId: run.runId,
    answerId: run.answerId,
    status: run.status,
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    lastPhase: run.lastPhase,
    ...(run.terminalReason ? { terminalReason: run.terminalReason } : {}),
    timeline: run.timeline,
    ...(run.omittedTimelineEvents ? { omittedTimelineEvents: run.omittedTimelineEvents } : {}),
  };
}

/** Returns the turn's MCP servers and calls, or null for a turn that had no MCP tools. */
export function buildMcpSection(d: ContextDiagnostics): McpDiagnostics | null {
  return d.mcp ?? null;
}
