export { AttachmentSource } from "./AttachmentSource";
export type { AttachmentSourceOptions } from "./AttachmentSource";

export { SourceManager } from "./DataSource";
export type { DataSource, DataSourceDescriptor, SourceKind } from "./DataSource";

export type {
  EvidenceCallProvenance,
  EvidenceProvenance,
  EvidenceRegistry,
  RegisteredWebResult,
  ResearchEvidenceSnapshot,
  WebHandleEntry,
} from "./evidence";
export { WebResultCapacityError, isWebResultCapacityError } from "./evidence";
export { MAX_EXPORTED_WEB, selectRunEvidence } from "./runEvidence";

export { validatePublicWebUrl } from "./WebUrlPolicy";
export type { WebUrlValidationResult } from "./WebUrlPolicy";
