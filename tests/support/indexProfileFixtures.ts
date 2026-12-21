import type { EnrichmentProfileState, IndexProfile, IndexingState } from "@adapters/indexing";
import { DEFAULT_INDEX_PROFILE, cloneIndexProfile } from "@adapters/settings";

export function indexProfile(overrides: Partial<IndexProfile> = {}): IndexProfile {
  return { ...cloneIndexProfile(DEFAULT_INDEX_PROFILE), isSuspended: false, ...overrides };
}

export function indexingState(overrides: Partial<IndexingState> = {}): IndexingState {
  return {
    status: "idle",
    scannedFiles: 0,
    totalFiles: 0,
    progress: 0,
    indexedFiles: 0,
    skippedFiles: 0,
    embeddedChunks: 0,
    deferredFiles: 0,
    failedFiles: 0,
    isStale: false,
    ...overrides,
  };
}

export function enrichmentState(
  overrides: Partial<EnrichmentProfileState> = {},
): EnrichmentProfileState {
  return {
    status: "idle",
    processed: 0,
    total: 0,
    extracted: 0,
    skipped: 0,
    failed: 0,
    ...overrides,
  };
}
