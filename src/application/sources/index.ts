export { AttachmentSource } from "./AttachmentSource";
export { McpSource } from "./McpSource";
export { McpResultHandles } from "./McpResultHandles";
export type { McpResultHandle } from "./McpResultHandles";
export type { McpAutoIndex } from "./mcpAutoIndex";
export type { AttachmentSourceOptions } from "./AttachmentSource";

export { SourceManager } from "./DataSource";
export type { DataSource, DataSourceDescriptor, SourceKind } from "./DataSource";

export type {
  ComputationRecord,
  ComputationRecorder,
  EvidenceCallProvenance,
  EvidenceProvenance,
  EvidenceRegistry,
  RegisteredWebResult,
  ResearchEvidenceSnapshot,
  WebHandleEntry,
} from "./evidence";
export {
  WebResultCapacityError,
  citedWebEvidenceId,
  isWebResultCapacityError,
  mcpEvidenceId,
  webEvidenceId,
} from "./evidence";
export { MAX_EXPORTED_WEB, selectRunEvidence } from "./runEvidence";
export { resolveArtifactCitations } from "./artifactCitations";

export { describeUnsafeWebUrl, validatePublicWebUrl } from "./WebUrlPolicy";
export type { WebUrlValidationResult } from "./WebUrlPolicy";

export {
  citationIdsFromText,
  citationOccurrencesFromText,
  citationsForEvidence,
  dedupeEvidence,
  expandShortWebCitations,
  mergeCitationRemovalCounts,
  mergeCitations,
  normalizeCitationTokens,
  removeUnknownCitationTokens,
  webUrlEvidenceIndex,
  type NormalizedCitationTokens,
  type NormalizeCitationTokenOptions,
} from "./citations";
export {
  expandShortSourceCitations,
  type ExpandedShortSourceCitations,
} from "./shortSourceCitations";
export {
  boundedUnreadUrls,
  openedEvidenceIds,
  summarizeUnreadWebEvidence,
  unreadWebChunks,
  validateUnreadWebEvidence,
} from "./unreadWebEvidence";

export { citedChatWebEvidenceIds } from "./chatCitedPages";
