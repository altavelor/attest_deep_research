import { ApiFormat, ChatApiProtocol } from "./agent/protocol";
import { INDEX_ADD_TOOL } from "./agent/toolNames";
import { ChatToolChoice, ToolCallingCapabilities } from "./agent/tool";
import { isMcpToolName, type McpDiagnostics } from "./mcp";
import { withholdMcpText } from "./retrieval";
import type { RunUsageDiagnostics } from "./diagnosticsRun";
import type { DeepResearchQuality } from "./diagnosticsQuality";
import type { ReviewDiagnostics } from "./diagnosticsReview";
import type { SubAgentSessionTrace } from "./diagnosticsTrace";
import type { WebRequestTotals, WebSourceSelectionDiagnostics } from "./diagnosticsWeb";
import type { PromptSectionMark, RunPromptSnapshot } from "./diagnosticsPromptTypes";
import type { RunSettingsSnapshot } from "./diagnosticsSettingsTypes";

export type { RunUsageDiagnostics } from "./diagnosticsRun";
export type { DeepResearchQuality } from "./diagnosticsQuality";
export type {
  ReviewCallDiagnostic,
  ReviewCallOutcome,
  ReviewDiagnostics,
  ReviewRoundDiagnostic,
} from "./diagnosticsReview";
export type { SubAgentRunTrace, SubAgentSessionTrace, SubAgentStepTrace } from "./diagnosticsTrace";
export type {
  WebRequestTotals,
  WebSourceDiagnostic,
  WebSourceOutcome,
  WebSourceRequestCount,
  WebSourceSelectionDiagnostics,
} from "./diagnosticsWeb";

export type ContextMode = "include" | "filter";

export type ContextSourceRole =
  "attached" | "mention" | "active" | "question" | "retrieval" | "graph" | "web";

export interface ContextDiagnosticSource {
  path: string;
  role: ContextSourceRole;
  status: "included" | "filtered" | "dropped" | "missing" | "unsupported" | "failed";
  chunkCount?: number;
  includedTokens?: number;
  droppedTokens?: number;
  reason?: string;
}

export interface ContextBudgetGroup {
  name: "history" | "explicit" | "graph" | "retrieval" | "web" | "reserved-output";
  usedTokens: number;
  droppedItems: number;
  allocatedTokens?: number;
  includedItems?: number;
}

export interface EvidencePlannerDiagnostics {
  webIntent: {
    detected: boolean;
    reason: "explicit-web" | "web-only" | "freshness-keyword" | "none";
    matchedTerms: string[];
  };
  localEvidenceQuality: {
    weak: boolean;
    explicitChunks: number;
    graphChunks: number;
    retrievalChunks: number;
    averageRetrievalScore?: number;
    reasons: string[];
  };
  budget: {
    policy: "local-first" | "freshness" | "weak-local" | "web-only" | "index-only";
    evidenceLimit: number;
    contextLimitTokens?: number;
    reservedOutputTokens?: number;
    groups: ContextBudgetGroup[];
  };
  dropped: {
    explicitChunkIds: string[];
    graphChunkIds: string[];
    retrievalChunkIds: string[];
    webChunkIds: string[];
  };
}

export type GraphEdgeType = "forward_link" | "embed" | "backlink" | "question_link";

export interface ContextGraphEdgeDiagnostic {
  from: string;
  to: string;
  type: GraphEdgeType;
  depth: number;
}

export interface ContextGraphCandidateDiagnostic {
  path: string;
  status: "included" | "dropped" | "unresolved" | "unsupported";
  reason?: string;
  score?: number;
  edges: ContextGraphEdgeDiagnostic[];
}

export interface ContextGraphDiagnostics {
  enabled: boolean;
  source: "metadataCache" | "parserFallback" | "mixed" | "none";
  depth: number;
  rootPaths: string[];
  included: ContextGraphCandidateDiagnostic[];
  dropped: ContextGraphCandidateDiagnostic[];
  unresolved: ContextGraphCandidateDiagnostic[];
  limits: {
    maxForwardLinksPerRoot: number;
    maxEmbedsPerRoot: number;
    maxBacklinksPerRoot: number;
    maxGraphCandidatesTotal: number;
  };
}

export interface ToolCapabilityProbeAudit {
  ranAt: string;
  modelName: string;
  apiFormat: ApiFormat;
  results: {
    required: string[];
    specific: string[];
    auto: string[];
  };
  rawCapabilities: {
    calls: boolean;
    choiceRequired: boolean;
    choiceSpecific: boolean;
    parallelCalls: boolean;
  };
}

export interface ContextDiagnostics {
  reportSchemaVersion?: 2 | 4;
  executionStrategy?: ResearchExecutionStrategy;

  question?: string;

  settings?: RunSettingsSnapshot;

  prompt?: RunPromptSnapshot;

  modelName?: string;

  modelApiFormat?: ApiFormat;

  searchMode?: string;

  probeAudit?: ToolCapabilityProbeAudit;

  toolCapabilities?: ToolCallingCapabilities;

  capabilityProvenance?: Record<string, string>;
  contextMode: ContextMode;
  explicitSources: ContextDiagnosticSource[];
  mentionSources: ContextDiagnosticSource[];
  activeSources: ContextDiagnosticSource[];
  graph: ContextGraphDiagnostics;
  retrieval: {
    queryVariants: string[];
    includedChunkIds: string[];
    droppedChunkIds: string[];
    filteredSourcePaths: string[];
    rankedChunks?: RetrievalChunkDiagnostic[];
  };
  budget: {
    limitTokens?: number;
    usedTokens: number;
    reservedOutputTokens?: number;
    groups: ContextBudgetGroup[];
  };
  evidencePlanner?: EvidencePlannerDiagnostics;
  web?: WebContextDiagnostics;

  webSourceSelections?: WebSourceSelectionDiagnostics[];

  omittedWebSourceSelections?: number;

  webRequests?: WebRequestTotals;
  index?: ContextIndexDiagnostics;
  indexDescription?: IndexDescriptionPromptDiagnostics;
  tools: ToolCallDiagnostic[];
  warnings: string[];
  thinking?: ThinkingAttemptDiagnostics;
  reasoning?: ReasoningDiagnostics;
  run?: RunDiagnostics;
  attempts?: AttemptDiagnostics[];
  stream?: StreamDiagnostics;
  projection?: ProjectionDiagnostics;
  delivery?: DeliveryDiagnostics;
  answer?: AnswerDiagnostics;
  deepResearch?: DeepResearchDiagnostics;
  usage?: RunUsageDiagnostics;
  subAgentSessions?: SubAgentSessionTrace[];
  mcp?: McpDiagnostics;
}

export type DeepResearchTurnKind =
  "start" | "decision" | "continue" | "cancel" | "report" | "rewrite";

export interface DeepResearchBranchDiagnostic {
  branchId: string;
  title: string;
  sourceScope: string;
  enabled: boolean;
  priority: string;
  dependsOn?: string[];
}

export interface DeepResearchChildRunDiagnostic {
  attempt: number;
  path: "main" | "sub-agent";
  rounds: number | null;
  searches: number | null;
  evidenceItems: number | null;
  tools?: Record<string, number>;
  allocatedRounds: number;
  allocatedSearches: number;
  childOutcome?: string;
  childEvidence?: number;
  fetches?: number;
  sources?: number;
  claims?: number;
  quotedClaims?: number;
  error?: string;
  startedAt?: string;
  endedAt?: string;
  sessionId?: string;
  runId?: string;
}

export interface DeepResearchWorkDiagnostic {
  workId: string;
  kind: "gather" | "test" | "follow-up";
  branchId: string;
  runner: string;
  state: string;
  terminalReason: string | null;
  attempts: number;
  findingChars: number;
  citationTokens: number;
  unreadSources?: number;
  citedUnreadSources?: number;
  citedUnreadTokens?: number;
  partial: boolean;
  runs: DeepResearchChildRunDiagnostic[];
}

export interface DeepResearchDiagnostics {
  researchId: string | null;
  turnKind: DeepResearchTurnKind;
  phaseBefore: string | null;
  phaseAfter: string | null;
  terminalReason: string | null;
  stopReason: string | null;
  summaryFailure?: string | null;
  quality?: DeepResearchQuality;
  review?: ReviewDiagnostics;
  tokensByStage?: Array<{
    stage: string;
    inputTokens: number;
    outputTokens: number;
    requests?: number;
    limitedRequests?: number;
    extractionRequests?: number;
    limitedExtractionRequests?: number;
    startedAt?: string;
    endedAt?: string;
  }>;
  plan: {
    revision: number;
    preset: string;
    limits: Record<string, number>;
    branches: DeepResearchBranchDiagnostic[];
  } | null;
  budget: {
    consumed: Array<{ dimension: string; used: number; limit: number | null }>;
    activeMs: number;
    activeLimitMs: number | null;
    closedReason: string | null;
    closedDimension: string | null;
    openAllocations: number;
  } | null;
  works: DeepResearchWorkDiagnostic[];
  omittedWorks: number;
  hypotheses: Array<{ hypothesisId: string; status: string }>;
  cycleDecisions: Array<{ ordinal: number; decision: string; reason: string }>;
}

export interface AnswerDiagnostics {
  characters: number;
  words: number;
  sentences: number;
  citations: {
    occurrences: number;
    uniqueLabels: number;
    per100Words: number;
    sentenceCoverage: number;
    maxLabelsPerSentence: number;
    byLabel: Record<string, number>;
    uncitedPromptSourceIds: string[];
    collapsedOccurrences: number;
    verificationRan: boolean;
    unknownCitationIds: string[];
    unverifiedCitations: string[];
  };
}

export interface DiagnosticTimelineEvent {
  offsetMs: number;
  type: string;
  round?: number;
  status?: string;
  reason?: string;
}

export interface RunDiagnostics {
  runId: string;
  answerId: string;
  status: "completed" | "failed" | "cancelled" | "replaced";
  startedAt: string;
  durationMs: number;
  lastPhase: string;
  terminalReason?: string;
  timeline: DiagnosticTimelineEvent[];
  omittedTimelineEvents?: number;
  budgets?: Record<string, { used: number; limit: number }>;
}

export interface AttemptDiagnostics {
  attempt: number;
  protocol: ChatApiProtocol;
  status: "completed" | "failed" | "cancelled";
  outputEmitted: boolean;
  errorCode?: string;
  fallbackDecision?: string;
}

export interface StreamDiagnostics {
  protocol: ChatApiProtocol;
  protocolSource: "profile" | "cache" | "probe" | "fallback";
  observedDialects: string[];
  frameCount: number;
  malformedFrameCount: number;
  ignoredEventCount: number;
  reasoningDeltaCount: number;
  textDeltaCount: number;
  toolDeltaCount: number;
  synthesizedStartCount: number;
  synthesizedEndCount: number;
  aliasConflictCount: number;
  terminalEventObserved: boolean;
  doneMarkerObserved: boolean;
  warnings: string[];
  firstByteMs?: number;
  firstReasoningMs?: number;
}

export interface ProjectionDiagnostics {
  reasoningSegments: number;
  checkpointsCreated: number;
  finalAnswersCommitted: number;
  bufferedTextChars: number;
  staleEventsIgnored: number;
  duplicateDeltasIgnored: number;
  classifications: Array<{
    round: number;
    classification: "intermediate" | "final" | "discarded";
    reason: string;
  }>;
}

export interface DeliveryDiagnostics {
  projectorEventsReceived: number;
  uiPatchesApplied: number;
  coalescedUpdates: number;
  markdownRenders: number;
  staleRunEventsIgnored: number;
  persistenceStatus: "not-requested" | "saved" | "failed";
  reloadRestored?: boolean;
}

export interface ReasoningDiagnostics {
  protocol: ChatApiProtocol;
  capabilitySource?: "metadata" | "probe" | "manual" | "observed";
  observedFormats?: string[];
  configuredEffort?: string;
  summaryRequested: boolean;
  summaryAvailable: boolean;
  reasoningItemCount: number;
  continuationRounds: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
}

export interface ReasoningSegmentAttribution {
  segmentId: string;
  round: number;
  phase: string;
  chars: number;
}

export interface PromptDeltaMessageDiagnostic {
  role: string;
  chars: number;

  content?: string;

  images?: number;

  truncatedChars?: number;
  toolCallId?: string;

  toolCallNames?: string[];
}

export interface RoundPromptDeltaDiagnostic {
  round: number;

  toolChoice: string;

  viaContinuation?: boolean;
  messages: PromptDeltaMessageDiagnostic[];
}

export interface SubAgentGroupSummary {
  count: number;
  totalDurationMs: number;
  maxDurationMs: number;
  roundLimitHits: number;
  synthesisFallbacks: number;
  searchCalls: number;
}

export interface SubAgentRunSummary extends SubAgentGroupSummary {
  topLevelSearchCalls: number;
  importedSources: number;
  droppedSources: number;
}

export interface ContextAgingDiagnostics {
  passes: number;
  results: number;
  savedChars: number;
}

export interface ThinkingAttemptDiagnostics {
  policyReason: string;
  requiredTools: string[];
  bootstrapChoice?: ChatToolChoice;
  satisfiedTools: string[];
  repairedTools: string[];
  rounds: number;
  totalCalls: number;
  duplicateCalls: number;
  fallbackReason?: string;
  finalAnswerSource?: "clean-synthesis";
  duplicatedCost: boolean;
  capabilityProvenance?: Record<string, string>;
  unknownCitationIds?: string[];

  unverifiedCitations?: string[];
  phases?: string[];
  promptDeltas?: RoundPromptDeltaDiagnostic[];
  promptSections?: PromptSectionMark[];
  reasoningSegments?: ReasoningSegmentAttribution[];
  stopReasons?: string[];
  budgets?: {
    maxRounds: number;
    maxResultChars: number;
    usedResultChars: number;
  };

  subAgents?: SubAgentRunSummary;

  mapSources?: SubAgentGroupSummary;

  contextAging?: ContextAgingDiagnostics;
}

export interface IndexDescriptionPromptDiagnostics {
  freshness: "current" | "stale" | "failed" | "missing";
  textHash: string;
  algorithmVersion: number;
  generatedAt: string;
  indexUpdatedAt: string;
  representativeChunkCount: number;
  truncated: boolean;
  usedFallback: boolean;
  failureReason?: string;
}

export interface IndexDescriptionPromptContext {
  text: string;
  diagnostics: IndexDescriptionPromptDiagnostics;
}

export type ResearchExecutionStrategy =
  "instant" | "instant-fallback" | "thinking" | "deep-research";

export interface WebContextDiagnostics {
  originalQuestion: string;
  queryStrategy: "direct" | "planned" | "fallback";
  queries: string[];
  requests: Array<{
    query: string;
    limit: number;
    maxFetches: number;
  }>;
  results: WebResultDiagnostic[];
  finalPrompt: {
    includedChunkIds: string[];
    usedTokens: number;
  };

  sourceSelection?: WebSourceSelectionDiagnostics;

  providerRequests?: WebRequestTotals;
}

export interface WebResultDiagnostic {
  chunkId: string;
  query: string;
  url: string;
  title: string;
  providerRank: number;
  processingRank?: number;
  relevanceScore: number;
  wasContentFetched: boolean;
  textSource: "fetched-content" | "search-snippet";
  textCharacters: number;
  estimatedTokens: number;
  textPreview: string;
  status: "candidate" | "included" | "dropped";
  promptOrder?: number;
  reason?: WebResultExclusionReason;
  contentFallbackReason?: "unreadable-fetched-content";
}

export type WebResultExclusionReason =
  "canonical-duplicate-url" | "unreadable-web-content" | "web-evidence-limit" | "evidence-planner";

export interface RetrievalChunkDiagnostic {
  id: string;
  path: string;
  rank: number;
  score: number;
  status: "included" | "dropped" | "filtered";
  reason?: string;
  dropReason?: "budget-overflow" | "score-threshold" | "policy" | "explicit-limit";
}

export interface ContextIndexDiagnostics {
  status: string;
  available: boolean;
  isStale?: boolean;
  indexedFiles?: number;
  errorMessage?: string;
}

export interface ToolCallDiagnostic {
  id: string;
  name: string;
  status: "success" | "failed" | "skipped";
  arguments: Record<string, unknown>;
  resultPreview?: string;
  resultBytes?: number;
  round: number;
  reason?: string;
  errorCode?: string;
  errorStatus?: number;
  errorContentType?: string;
  metadata?: Record<string, unknown>;
}

export const MCP_WITHHELD_ARGUMENTS: Readonly<Record<string, unknown>> = { withheld: "mcp" };

/**
 * Drops the arguments and result preview of an MCP tool call, or of `add_to_index`, whose arguments
 * can carry the address a server claimed, from its diagnostic so neither is ever held in diagnostics
 * or shared reports; the result size is kept. Another call loses only the MCP source text, framed by
 * its tool, from its result preview.
 */
export function withheldMcpPayload(diagnostic: ToolCallDiagnostic): ToolCallDiagnostic {
  if (!isMcpToolName(diagnostic.name) && diagnostic.name !== INDEX_ADD_TOOL) {
    return diagnostic.resultPreview === undefined
      ? diagnostic
      : { ...diagnostic, resultPreview: withholdMcpText(diagnostic.resultPreview) };
  }
  const { resultPreview: _preview, ...rest } = diagnostic;
  return { ...rest, arguments: { ...MCP_WITHHELD_ARGUMENTS } };
}
