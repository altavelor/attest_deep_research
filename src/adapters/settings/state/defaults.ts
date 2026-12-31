import { DEFAULT_CHUNK_LENGTH, DEFAULT_CHUNK_OVERLAP } from "@adapters/extractors/common";
import {
  DEFAULT_EMBEDDING_BATCH_SIZE,
  DEFAULT_FILE_VECTOR_SHARD_COUNT,
  DEFAULT_KEYWORD_MIN_TOKEN_LENGTH,
  DEFAULT_PDF_CHUNK_OVERLAP,
  DEFAULT_PDF_CHUNK_SIZE,
  IndexProfile,
} from "@adapters/indexing";
import { DEFAULT_RESEARCH_EXPORT_FOLDER } from "@core/research/deepResearch";
import { DUCKDUCKGO_DESCRIPTOR, WebSourceProfile } from "@core/web";
import {
  DEFAULT_DOWNLOAD_FOLDER,
  DEFAULT_INDEX_FOLDER,
  DEFAULT_INDEX_PROFILE_ID,
  DEFAULT_INDEX_PROFILE_NAME,
  DEFAULT_PROFILE_TIMESTAMP,
} from "./constants";
import { DEFAULT_NEW_CHAT_DEFAULTS } from "./newChatDefaults";
import { DEFAULT_UI_LANGUAGE } from "./uiLanguage";
import { readWebIndexSettings } from "./webIndex";
import { normalizeIndexProfileNumbers, normalizeVaultFolder } from "./parsers";
import { AttestSettings, OnboardingProfileIds } from "../types";

/**
 * Template for a newly created index profile. A vault gets no index profile
 * until the user asks for one, so this is a starting point for the wizard and
 * the settings screens, never a profile that exists on its own.
 */
export const DEFAULT_INDEX_PROFILE: IndexProfile = {
  id: DEFAULT_INDEX_PROFILE_ID,
  name: DEFAULT_INDEX_PROFILE_NAME,
  mode: "wholeVault",
  indexFolder: DEFAULT_INDEX_FOLDER,
  includeFolders: ["/"],
  excludeGlobs: [".trash/**", ".attest/**"],
  embeddingModelProfileId: "",
  isSuspended: true,
  suspendedReason: "Select an embedding model profile.",
  refreshMode: "manual",
  shardCount: DEFAULT_FILE_VECTOR_SHARD_COUNT,
  chunkSize: DEFAULT_CHUNK_LENGTH,
  chunkOverlap: DEFAULT_CHUNK_OVERLAP,
  pdfChunkSize: DEFAULT_PDF_CHUNK_SIZE,
  pdfChunkOverlap: DEFAULT_PDF_CHUNK_OVERLAP,
  embeddingBatchSize: DEFAULT_EMBEDDING_BATCH_SIZE,
  keywordIndex: {
    enabled: true,
    strategy: "source-shard",
    minTokenLength: DEFAULT_KEYWORD_MIN_TOKEN_LENGTH,
  },
  createdAt: DEFAULT_PROFILE_TIMESTAMP,
  updatedAt: DEFAULT_PROFILE_TIMESTAMP,
};

export const DEFAULT_WEB_SOURCES: readonly WebSourceProfile[] = [
  { sourceId: DUCKDUCKGO_DESCRIPTOR.id, activation: "auto", credentials: {} },
];

export const EMPTY_ONBOARDING_PROFILE_IDS: OnboardingProfileIds = {
  chatServerProfileId: "",
  chatModelProfileId: "",
  embeddingServerProfileId: "",
  embeddingModelProfileId: "",
  indexProfileId: "",
};

export const DEFAULT_SETTINGS: AttestSettings = {
  serverProfiles: [],
  chatModelProfiles: [],
  embeddingModelProfiles: [],
  activeEmbeddingModelProfileId: "",
  indexProfiles: [],
  includeFolders: [...DEFAULT_INDEX_PROFILE.includeFolders],
  excludeGlobs: [...DEFAULT_INDEX_PROFILE.excludeGlobs],
  webSources: DEFAULT_WEB_SOURCES.map(cloneWebSourceProfile),
  webIndex: readWebIndexSettings(undefined),
  mcpServers: [],
  newChatDefaults: { ...DEFAULT_NEW_CHAT_DEFAULTS },
  uiLanguage: DEFAULT_UI_LANGUAGE,
  useLinkedNotes: true,
  includeBacklinks: true,
  expandFilteredContextThroughLinks: false,
  graphContextDepth: 1,
  useWebWhenFreshnessNeeded: true,
  expandSearchQuery: true,
  scriptCalculations: true,
  downloadFolder: DEFAULT_DOWNLOAD_FOLDER,
  researchExportFolder: DEFAULT_RESEARCH_EXPORT_FOLDER,
  systemPromptAdditions: "",
  debugMode: false,
  onboardingCompleted: false,
  onboardingProfileIds: { ...EMPTY_ONBOARDING_PROFILE_IDS },
  modelCapabilityCache: {},
};

/**
 * Copies a stored web-source entry without sharing its credentials object.
 * Saved data is untrusted, so a malformed entry is passed through untouched and
 * left for `normalizeSettingsState` to drop.
 */
export function cloneWebSourceProfile(profile: WebSourceProfile): WebSourceProfile {
  if (typeof profile !== "object" || profile === null) {
    return profile;
  }

  return { ...profile, credentials: { ...profile.credentials } };
}

export function createIndexProfile(
  values: Partial<IndexProfile> &
    Pick<IndexProfile, "indexFolder" | "includeFolders" | "excludeGlobs">,
): IndexProfile {
  const profile: IndexProfile = {
    ...cloneIndexProfile(DEFAULT_INDEX_PROFILE),
    ...values,
    id: values.id ?? DEFAULT_INDEX_PROFILE_ID,
    name: values.name ?? DEFAULT_INDEX_PROFILE_NAME,
    mode: values.mode ?? "wholeVault",
    indexFolder: normalizeVaultFolder(values.indexFolder),
    includeFolders: [...values.includeFolders],
    excludeGlobs: [...values.excludeGlobs],
    embeddingModelProfileId: values.embeddingModelProfileId ?? "",
    shardCount: DEFAULT_FILE_VECTOR_SHARD_COUNT,
    keywordIndex: {
      enabled: true,
      strategy: "source-shard",
      minTokenLength: DEFAULT_KEYWORD_MIN_TOKEN_LENGTH,
    },
  };
  normalizeIndexProfileNumbers(profile);
  return profile;
}

export function cloneIndexProfile(profile: IndexProfile): IndexProfile {
  return {
    ...profile,
    includeFolders: [...profile.includeFolders],
    excludeGlobs: [...profile.excludeGlobs],
    sourceKinds: profile.sourceKinds ? [...profile.sourceKinds] : undefined,
    indexDescription: profile.indexDescription
      ? { ...profile.indexDescription, diagnostics: { ...profile.indexDescription.diagnostics } }
      : undefined,
    keywordIndex: { ...profile.keywordIndex },
  };
}
