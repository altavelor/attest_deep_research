import type { McpTurnToolset } from "@application/ports/mcp";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import { RetrievalResult } from "./retrieval";
import { RetrievalOptions, RetrievalQueryVariant } from "@core/retrieval";
import { ResearchAnswer } from "@core/answer";
import type { ConversationRegistryPromptView } from "@core/chat/sourceRegistry";
import { ContextDiagnostics, ContextMode } from "@core/diagnostics";
import { LanguageInventoryItem, type RetrievedChunk } from "@core/model";
import { SourceReference } from "@core/model";
import { ResearchChatHistoryMessage } from "@core/research";
import {
  FindInIndexOptions,
  FindInIndexMatch,
  IndexChunkListItem,
  IndexChunkListOptions,
  IndexChunkReadOptions,
  IndexChunkReadResult,
  IndexSectionReadOptions,
  IndexSectionReadResult,
  IndexCursorPage,
  IndexMetadataSearchOptions,
  IndexSourceInventoryItem,
  IndexSourceInventoryOptions,
  IndexSourceOutline,
  IndexSourceSummary,
} from "@application/ports/retrieval";
import { SharedReference, SourceDocumentMetadata } from "@application/ports/documentMetadata";
import { SourceDocumentSummaries } from "@application/ports/documentSummaries";
import { ClaimGroup, FindClaimsOptions } from "@application/ports/documentClaims";
import type {
  ResearchSubAgentContext,
  SubAgentDelegator,
  SubAgentParentRun,
} from "@application/ports/subAgent";
import type { MapSourcesRunContext } from "@application/ports/mapSources";
import type { ResearchStatePort } from "@application/ports/researchState";
import type {
  ResearchActivity,
  ResearchArtifactReference,
  ResearchPlanMode,
  ResearchPreset,
  ResearchTurnInput,
} from "@core/research/deepResearch";

export interface IndexedUrlReference {
  id: string;
  url: string;
  normalizedUrl: string;
  purpose: string | null;
  context: string;
  chunkId: string;
  source: SourceReference;
}

export interface IndexedUrlInventoryOptions {
  cursor?: string;
  limit: number;
  sourcePath?: string;
}

export interface IndexedUrlInventoryResult {
  items: IndexedUrlReference[];
  nextCursor?: string;
}

export interface UrlStatusCheckRequest {
  url: string;
}

export interface UrlStatusCheckResult {
  url: string;
  state: "reachable" | "unreachable" | "unknown";
  ok: boolean;
  status?: number;
  statusText?: string;
  finalUrl?: string;
  error?: string;
}

export interface UrlStatusChecker {
  checkUrls(
    urls: UrlStatusCheckRequest[],
    options: { timeoutMs: number; signal: AbortSignal },
  ): Promise<UrlStatusCheckResult[]>;
}

/** A refusal of one retriever read whose code and message are safe to show the model. */
export class RetrieverRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RetrieverRefusal";
  }
}

export interface ResearchRetriever {
  search(query: string, options: RetrievalOptions): Promise<RetrievalResult>;
  getLanguageInventory?(): Promise<LanguageInventoryItem[]>;
  listIndexedUrls?(options: IndexedUrlInventoryOptions): Promise<IndexedUrlInventoryResult>;
  listIndexSources?(
    options: IndexSourceInventoryOptions,
  ): Promise<IndexCursorPage<IndexSourceInventoryItem>>;
  listIndexChunks?(options: IndexChunkListOptions): Promise<IndexCursorPage<IndexChunkListItem>>;
  readIndexChunk?(options: IndexChunkReadOptions): Promise<IndexChunkReadResult>;
  readIndexSection?(options: IndexSectionReadOptions): Promise<IndexSectionReadResult | null>;
  getSourceMetadata?(sourcePath: string): Promise<SourceDocumentMetadata | null>;
  getSourceSummary?(sourcePath: string): Promise<SourceDocumentSummaries | null>;
  listSharedReferences?(options: { minSources: number }): Promise<SharedReference[]>;
  findClaims?(options: FindClaimsOptions): Promise<ClaimGroup[]>;
  findInIndex?(options: FindInIndexOptions): Promise<IndexCursorPage<FindInIndexMatch>>;
  summarizeIndexSource?(
    sourcePath: string,
    maxSections: number,
  ): Promise<IndexSourceSummary | null>;
  getIndexSourceOutline?: (sourcePath: string) => Promise<IndexSourceOutline | null>;
  searchIndexByMetadata?(
    options: IndexMetadataSearchOptions,
  ): Promise<IndexCursorPage<IndexSourceInventoryItem>>;
}

export interface QueryVariantsRequest {
  query: string;
  languageInventory: LanguageInventoryItem[];
  maxVariants?: number;
  signal?: AbortSignal;
}

export interface QueryExpansion {
  buildVariants(request: QueryVariantsRequest): Promise<RetrievalQueryVariant[]>;
}

export type { ResearchMode, ResearchSearchMode } from "@core/research";
import type { ResearchMode, ResearchSearchMode } from "@core/research";

export interface FinishedReport {
  markdown: string;
  revision: number;
}

export interface RunMetrics {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  requests: number;
  mainContextTokens?: number;
  streamedOutputChars?: number;
  streamedOutputCharsBySession?: Readonly<Record<string, number>>;
}

export interface ResearchRequest {
  question: string;
  includeWebSearch?: boolean;
  searchMode?: ResearchSearchMode;
  mode?: ResearchMode;
  contextPaths?: string[];
  attachments?: ChatAttachment[];
  earlierAttachments?: ChatAttachment[];
  contextMode?: ContextMode;
  activeFilePath?: string;
  includeActiveFile?: boolean;
  includeContextDiagnostics?: boolean;

  forceSubAgent?: boolean;
  thinkingLevel?: ResearchPreset;
  chatHistory?: ResearchChatHistoryMessage[];
  conversationRegistry?: ConversationRegistryPromptView;
  finalizeAnswer?: (answer: ResearchAnswer) => ResearchAnswer;
  resolveEvidence?: (revisionIds: readonly string[]) => RetrievedChunk[];
  finishedReport?: (researchId: string) => FinishedReport | null;
  signal?: AbortSignal;
  onRunMetrics?: (metrics: RunMetrics) => void;
  subAgentDelegator?: SubAgentDelegator;
  subAgentParent?: SubAgentParentRun;
  subAgentResearch?: ResearchSubAgentContext;
  subAgentMapSources?: MapSourcesRunContext;
  research?: ResearchTurnInput;
  researchState?: ResearchStatePort;
  researchDepths?: {
    chosen(): ResearchPreset;
    boundTo(researchId: string): ResearchPreset | null;
    bind(researchId: string, preset: ResearchPreset): void;
  };
  researchPlanModeOf?: (researchId: string) => ResearchPlanMode;
  mcp?: McpTurnToolset;
}

export interface RoundEvent {
  type: "round";
  round: number;
  limit: number;
  inputTokens?: number;
  outputTokens?: number;
}

export type ResearchStreamEvent =
  | { type: "status"; message: string }
  | RoundEvent
  | { type: "delta"; content: string }
  | { type: "reasoning"; segmentId: string; content: string }
  | { type: "checkpoint-delta"; checkpointId: string; round: number; content: string }
  | { type: "checkpoint-complete"; checkpointId: string; round: number }
  | { type: "checkpoint-promote"; checkpointId: string; round: number }
  | {
      type: "tool-call-start";
      id: string;
      name: string;
      label: string;
      round: number;
      args?: Record<string, unknown>;

      fetchTargets?: string[];

      searchSources?: string[];

      parentId?: string;
    }
  | {
      type: "tool-call-end";
      id: string;
      ok: boolean;
      resolvedLabel?: string;
      resultSummary?: string;
      resultJson?: string;
      parentId?: string;
    }
  | { type: "sub-agent-phase"; parentId: string; phase: string }
  | { type: "answer-reset" }
  | { type: "research"; reference: ResearchArtifactReference }
  | { type: "research-activity"; activity: ResearchActivity }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "context"; diagnostics: ContextDiagnostics }
  | { type: "complete"; answer: ResearchAnswer };

export type VaultQueryVariants = RetrievalQueryVariant[] | undefined;
