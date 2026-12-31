export { rankSectionsByQuery, splitIntoSections } from "./sectionRanking";
export type { RankedSection, SectionRankingOptions } from "./sectionRanking";
export { pageFingerprint } from "./pageFingerprint";
export { MAX_PAGE_LINKS, type PageLink } from "./pageLink";
export {
  escapePdfPageMarkers,
  firstPdfPageMarkerOffset,
  MAX_PDF_PAGES,
  pagePositions,
  pdfPageMarker,
  type PagePosition,
} from "./pageStructure";
export { isBotCheckPage, MAX_BOT_CHECK_CHARS } from "./pageBlocks";
export {
  MAX_PAGE_MATCHES,
  findInText,
  pageOutline,
  pageSearchTerms,
  readRange,
  splitsInsideToken,
  trimToBoundary,
  type PageMatch,
  type PageOutlineEntry,
  type PageRange,
  type PageSearchMode,
} from "./pageSearch";

export {
  WEB_SOURCE_CATALOG,
  DUCKDUCKGO_DESCRIPTOR,
  findWebSourceDescriptor,
  areCredentialsComplete,
  IMAGE_SOURCE_IDS,
  isImageSourceId,
  isWebSourceActivation,
  isWebSourceActive,
  OPENVERSE_SOURCE_ID,
  WEB_SOURCE_ACTIVATIONS,
  WIKIMEDIA_COMMONS_SOURCE_ID,
} from "./webSources";

export { selectWebSources } from "./sourceSelection";
export {
  CASCADE_FIRST_WAVE_DIRECT,
  CASCADE_FIRST_WAVE_REFINE,
  CASCADE_NEXT_WAVE,
  CASCADE_WAVE_TIME_SHARE,
  DIRECT_STAGE_URLS,
  planWebWaves,
  webSearchStage,
} from "./cascade";
export type { WebSearchStage } from "./cascade";
export {
  PRESSURE_ELEVATED_REQUESTS,
  PRESSURE_HIGH_REQUESTS,
  pressureNarrowing,
  webPressureOf,
} from "./pressure";
export type { PressureNarrowing, WebPressure } from "./pressure";
export { hostAllowed } from "./hostAllowed";
export { isPageAddress, splitsSurrogatePair, wholeCharRange } from "./pageAddress";
export { assessWebTextQuality, canonicalizeWebEvidenceUrl } from "./evidenceQuality";
export type { WebTextQualityAssessment } from "./evidenceQuality";
export type {
  WebSelectionMode,
  WebSourceCandidate,
  WebSourceExclusion,
  WebSourceExclusionReason,
  WebSourceSelection,
  WebSourceSelectionEntry,
  WebSourceSelectionInput,
} from "./sourceSelection";

export {
  classifyWebQuery,
  mergeRankedResults,
  normalizeUrlForDedupe,
  isWebQueryIntent,
  WEB_QUERY_INTENTS,
  MAX_WEB_RESULT_LIMIT,
  MAX_WEB_QUERIES_PER_CALL,
  MAX_WEB_QUERY_CHARS,
  MAX_WEB_FETCH_RESULT_IDS,
} from "./queryPlanning";
export type { WebQueryIntent } from "./queryPlanning";

export { normalizeWebQuery, webQueryTokenKey, webSearchCacheKey } from "./queryKey";
export type { WebSearchCacheKeyInput } from "./queryKey";

export {
  MAX_WEB_QUERY_DOMAINS,
  MAX_WEB_QUERY_TERMS,
  excludeNegatedResults,
  parseWebQuery,
  readWebQuery,
  sanitizeWebTerm,
  validWebHosts,
  webQueryFromText,
  webQueryText,
} from "./webQuery";
export type { WebBatchQuery, WebQuery, WebQueryReading, WebQueryRejection } from "./webQuery";

export { attributeResults, planFacetUnion } from "./facetUnion";
export type { WebFacetUnion } from "./facetUnion";

export {
  WEB_QUERY_RECENCIES,
  isWebQueryRecency,
  inferQueryRecency,
  recencyFloor,
  detectQueryLanguage,
  extractSiteFilters,
  removeTemporalWords,
  stripTemporalNoise,
} from "./queryContext";
export type { WebQueryRecency, WebQueryLanguage, SiteFilterExtraction } from "./queryContext";
export type {
  WebQueryCapabilities,
  WebSourceActivation,
  WebSourceCategory,
  WebSourceCapabilities,
  WebSourceCredentialField,
  WebSourceDescriptor,
  WebSourceProfile,
} from "./webSources";
export * from "./pageLimits";
export {
  MAX_EXTRACT_CHARS,
  MAX_PAGE_EXTRACTS,
  extractsPerPage,
  selectVerbatimPassages,
  type VerbatimPassageLimits,
} from "./verbatimPassages";
export { prefixWithinLimit, type PageExtract, type PageExtractCandidate } from "./taskPassages";
export { describeUnsafeWebUrl, validatePublicWebUrl } from "./webUrlPolicy";
export type { WebUrlValidationResult } from "./webUrlPolicy";
