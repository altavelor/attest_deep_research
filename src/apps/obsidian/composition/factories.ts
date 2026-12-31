import { createResearchLabelCatalogue, type MessageKey } from "@adapters/i18n";
import { ChatCompletionsRoundAdapter } from "@adapters/model-provider";
import {
  LlmClaimExtractor,
  LlmDocumentMetadataExtractor,
  LlmDocumentSummarizer,
} from "@adapters/indexing";
import { EnrichIndexSources } from "@application/use-cases/enrichment";
import { ContextAssembler } from "@application/use-cases/chat";
import { stableId } from "@adapters/extractors";
import { DEFAULT_GRAPH_CONTEXT_LIMITS } from "@core/research";
import { ObsidianGraphContextProvider } from "@adapters/obsidian/ObsidianGraphContextProvider";
import {
  createResearchToolRegistry,
  ModelPageExtractor,
  NoteToolService,
  runToolLoop,
} from "@adapters/research-tools";
import { RunChatWebPages } from "@adapters/chat-web";
import { MAX_STORED_PAGE_CHARS, MOBILE_STORED_PAGE_CHARS } from "@core/web";
import { currentWebEmbedding, type PageAccess } from "./pageAccess";
import { ObsidianVaultWriter } from "@adapters/obsidian/ObsidianVaultWriter";
import { QuickJsScriptRunner } from "@adapters/sandbox";
import { ResearchService } from "@application/use-cases/research";
import type { ResearchSearchMode } from "@application/use-cases/research";
import {
  getActiveIndexProfile,
  resolvePageReaderModel,
  resolveToolCapabilities,
} from "@adapters/settings";
import { isResponsesCapabilityCurrent } from "@adapters/settings";
import { capabilityCacheKey } from "@adapters/settings";
import {
  resolveEffectiveChatApiProtocol,
  resolveEffectiveImages,
  resolveEffectiveReasoning,
} from "@adapters/settings";
import { FetchUrlStatusChecker } from "@adapters/web";
import { resolveIndexDescriptionForPrompt } from "@adapters/indexing";
import { obsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import { nativeWindowFetch } from "@apps/obsidian/nativeFetch";
import {
  requireChatModelProfile,
  requireServerProfile,
  findOptionalIndexProfile,
  resolveIndexProfileForUse,
  requireIndexProfile,
} from "./profileResolvers";
import { createWebPageReader, createWebSearchProvider } from "./webSearchFactory";
import {
  createDocumentImageLookup,
  createImageSearchRegistry,
  createNoteImageExtractor,
} from "./mediaFactory";
import type { WebQueryIntentClassifier } from "@application/web";
import { ModelWebQueryIntentClassifier } from "@application/web";
import {
  createChatModelClient,
  createQueryExpansionService,
  createResponsesRoundProvider,
} from "./modelClientFactory";
import {
  createContextExtractorsForProfile,
  createDocumentClaimStoreForProfile,
  createDocumentMetadataStoreForProfile,
  createDocumentSummaryStoreForProfile,
  createRetrieverForProfile,
  createVectorIndexStoreForProfile,
} from "./indexingFactory";

export type { CompositionContext } from "./CompositionContext";
export { createResearchExportService } from "./researchExportFactory";
export {
  createChatModelClient,
  createQueryExpansionService,
  createResponsesRoundProvider,
} from "./modelClientFactory";
export {
  createContextExtractorsForProfile,
  createDocumentClaimStoreForProfile,
  createDocumentMetadataStoreForProfile,
  createDocumentSummaryStoreForProfile,
  createEmbeddingClientForProfile,
  createExtractorsForProfile,
  createIndexingService,
  createRetrieverForProfile,
  createVectorIndexStoreForProfile,
} from "./indexingFactory";
import type { CompositionContext } from "./CompositionContext";
import { createAttachedFilesProvider, createRunPictureOptions } from "./imageFactory";

const UNTIMED_GENERATION = { generationTimeoutMs: null };

function turnIndexProfile(
  ctx: CompositionContext,
  indexProfileId: string | undefined,
  searchMode: ResearchSearchMode | undefined,
  indexOptional: boolean,
) {
  if (searchMode === "webOnly" || searchMode === "none") return undefined;
  const settings = ctx.getSettings();
  if (!indexOptional) return resolveIndexProfileForUse(settings, ctx.translator.t, indexProfileId);
  return findOptionalIndexProfile(settings, indexProfileId);
}

/**
 * Builds the research turn for one chat model profile. A turn that never reads
 * the index — web-only or explicit sources only — and a turn whose index is optional
 * are composed without one, so a vault with no built index still answers.
 */
export function createResearchService(
  ctx: CompositionContext,
  chatModelProfileId?: string,
  indexProfileId?: string,
  searchMode?: ResearchSearchMode,
  chatId?: string | null,
  pageAccess: PageAccess = "indexed",
  options?: { indexOptional: boolean },
): ResearchService {
  const settings = ctx.getSettings();
  const indexProfile = turnIndexProfile(
    ctx,
    indexProfileId,
    searchMode,
    options?.indexOptional === true,
  );
  const chatProfile = requireChatModelProfile(settings, ctx.translator.t, chatModelProfileId);
  const chatServer = requireServerProfile(settings, ctx.translator.t, chatProfile.serverProfileId);
  const reportedProfile = indexProfile ?? getActiveIndexProfile(settings);
  const retriever = indexProfile ? createRetrieverForProfile(ctx, indexProfile) : undefined;
  const vaultFiles = ctx.warmCaches.contextFiles();
  const attachedFiles = createAttachedFilesProvider(ctx, vaultFiles, chatId);
  const contextFiles = attachedFiles ?? vaultFiles;
  const contextExtractors = createContextExtractorsForProfile(ctx, reportedProfile);
  const toolResolution = resolveToolCapabilities(chatProfile.capabilities?.toolCalling);
  const toolsEnabled = toolResolution.capabilities.calls;
  const vaultWriter =
    toolsEnabled && chatProfile.toolsEnabled ? new ObsidianVaultWriter(ctx.app) : undefined;
  const scriptRunner = settings.scriptCalculations ? new QuickJsScriptRunner() : undefined;
  let effectiveProtocol = resolveEffectiveChatApiProtocol(chatProfile);
  if (
    effectiveProtocol === "responses" &&
    !isResponsesCapabilityCurrent(
      chatProfile.reasoningCapabilities,
      chatServer,
      chatProfile.modelName,
    )
  ) {
    effectiveProtocol = "chat-completions";
  }
  const reasoning = resolveEffectiveReasoning(chatProfile, effectiveProtocol);
  const modelRound = createResponsesRoundProvider(
    ctx,
    chatProfile,
    chatServer,
    effectiveProtocol,
    reasoning,
    UNTIMED_GENERATION,
  );
  const capabilitySnapshot =
    settings.modelCapabilityCache[
      capabilityCacheKey({
        baseUrl: chatServer.baseUrl,
        apiKey: chatServer.apiKey,
        model: chatProfile.modelName,
        protocol: effectiveProtocol,
      })
    ];

  const webPages = !chatId
    ? undefined
    : pageAccess === "direct"
      ? new RunChatWebPages(
          ctx.isMobile === true ? MOBILE_STORED_PAGE_CHARS : MAX_STORED_PAGE_CHARS,
        )
      : ctx.webPages?.open(chatId);
  const pageChunking = currentWebEmbedding(ctx);
  const readerChoice = resolvePageReaderModel(settings);
  const reader = readerChoice.profile
    ? {
        profile: readerChoice.profile,
        chatModel: createChatModelClient(
          ctx,
          readerChoice.server,
          readerChoice.profile,
          UNTIMED_GENERATION,
        ),
      }
    : undefined;
  return new ResearchService({
    retriever,
    ...(webPages ? { webPages } : {}),
    toolsetFactory: (options) =>
      createResearchToolRegistry(options, {
        fetch: nativeWindowFetch,
        ...(scriptRunner ? { scriptRunner } : {}),
        pageChunking: () => pageChunking,
      }),
    modelRoundFactory: (model) => new ChatCompletionsRoundAdapter(model),
    pageExtractorFactory: (chatModel) =>
      new ModelPageExtractor({
        chatModel,
        model: reader?.profile.modelName ?? chatProfile.modelName,
      }),
    ...(reader ? { pageReaderChatModel: reader.chatModel } : {}),
    runToolLoop,
    translate: (key, params) => ctx.translator.t(key as MessageKey, params),
    researchLabels: createResearchLabelCatalogue(),
    chatModel: createChatModelClient(ctx, chatServer, chatProfile, UNTIMED_GENERATION),
    ...(modelRound ? { modelRound } : {}),
    reasoning,
    subAgentLogger: ctx.logger,
    reasoningDiagnostics: {
      protocol: effectiveProtocol,
      capabilitySource: capabilitySnapshot?.source ?? chatProfile.reasoningCapabilities?.source,
      observedFormats: capabilitySnapshot?.reasoning.responseFormats,
      summaryAvailable: chatProfile.reasoningCapabilities?.summary === true,
    },
    chatModelName: chatProfile.modelName,
    systemPromptAdditions: settings.systemPromptAdditions,
    chatOptions: {
      temperature: chatProfile.temperature,
      maxTokens: chatProfile.maxTokens,
    },
    contextLimitTokens: chatProfile.capabilities?.contextLength,
    ...(settings.expandSearchQuery && retriever
      ? { queryExpansion: createQueryExpansionService(ctx, chatProfile, chatServer) }
      : {}),
    contextAssembler: new ContextAssembler({
      files: contextFiles,
      extractors: contextExtractors,
      graph: new ObsidianGraphContextProvider(ctx.app.vault, ctx.app.metadataCache),
      generateId: stableId,
    }),
    graphContext: {
      enabled: settings.useLinkedNotes,
      includeBacklinks: settings.includeBacklinks,
      expandFilteredContextThroughLinks: settings.expandFilteredContextThroughLinks,
      depth: settings.graphContextDepth === 2 ? 2 : 1,
      limits: DEFAULT_GRAPH_CONTEXT_LIMITS,
    },
    evidencePlanner: {
      useWebWhenFreshnessNeeded: settings.useWebWhenFreshnessNeeded,
    },
    webPageReader: createWebPageReader({ settings, logger: ctx.logger, isMobile: ctx.isMobile }),
    searchProvider: createSearchProvider(
      ctx,
      new ModelWebQueryIntentClassifier({
        chatModel: createChatModelClient(ctx, chatServer, chatProfile),
        model: chatProfile.modelName,
      }),
    ),
    ...createRunPictureOptions(
      ctx,
      resolveEffectiveImages(chatProfile),
      attachedFiles,
      !!vaultWriter,
    ),
    ...(ctx.chatImages && chatId
      ? { chatImages: { store: ctx.chatImages, owner: { kind: "chat" as const, id: chatId } } }
      : {}),
    ...(createImageSearchRegistry(ctx) ? { imageSearch: createImageSearchRegistry(ctx)! } : {}),
    ...(indexProfile
      ? {
          documentImages: createDocumentImageLookup(
            ctx,
            createVectorIndexStoreForProfile(ctx, indexProfile),
          ),
          indexDescription: resolveIndexDescriptionForPrompt(indexProfile),
        }
      : {}),
    getIndexStatus: () => {
      const state = ctx.getIndexingState(reportedProfile.id);
      return {
        status: state.status,
        available: Boolean(reportedProfile.lastIndexedAt || state.indexedFiles > 0),
        isStale: state.isStale,
        indexedFiles: state.indexedFiles,
        ...(state.errorMessage ? { errorMessage: state.errorMessage } : {}),
      };
    },
    urlStatusChecker: new FetchUrlStatusChecker({ fetch: obsidianRequestFetch }),
    toolsEnabled,
    toolCapabilities: toolResolution.capabilities,
    toolCapabilityProvenance: toolResolution.provenance,
    toolCapabilityProbeAudit: chatProfile.capabilities?.toolCalling?.probeAudit,
    apiFormat: chatServer.apiFormat,
    noteTools: toolsEnabled
      ? new NoteToolService({
          files: contextFiles,
          extractors: contextExtractors,
          getActiveFilePath: () => ctx.app.workspace.getActiveFile()?.path,
          writer: vaultWriter,
          documentImages: createNoteImageExtractor(ctx),
        })
      : undefined,
    vaultWriter,
    downloadFolder: settings.downloadFolder,
  });
}

/**
 * Index enrichment (SPEC-corpus-knowledge R3): extracts bibliographic metadata
 * for every indexed source with the active chat model. Triggered explicitly
 * (command) — never as a silent side effect of indexing, because it spends
 * LLM tokens proportional to corpus size.
 */
export function createEnrichmentService(
  ctx: CompositionContext,
  indexProfileId: string,
  chatModelProfileId?: string,
): EnrichIndexSources {
  const settings = ctx.getSettings();
  const indexProfile = requireIndexProfile(settings, ctx.translator.t, indexProfileId);
  const chatProfile = requireChatModelProfile(settings, ctx.translator.t, chatModelProfileId);
  const server = requireServerProfile(settings, ctx.translator.t, chatProfile.serverProfileId);

  const provider = createChatModelClient(ctx, server, chatProfile);
  return new EnrichIndexSources({
    retriever: createRetrieverForProfile(ctx, indexProfile),
    metadataStore: createDocumentMetadataStoreForProfile(ctx, indexProfile),
    extractor: new LlmDocumentMetadataExtractor({
      provider,
      model: chatProfile.modelName,
    }),
    summaryStore: createDocumentSummaryStoreForProfile(ctx, indexProfile),
    summarizer: new LlmDocumentSummarizer({
      provider,
      model: chatProfile.modelName,
    }),
    claimStore: createDocumentClaimStoreForProfile(ctx, indexProfile),
    claimExtractor: new LlmClaimExtractor({
      provider,
      model: chatProfile.modelName,
    }),
  });
}

export function createSearchProvider(
  ctx: CompositionContext,
  intentClassifier?: WebQueryIntentClassifier,
) {
  return createWebSearchProvider({
    settings: ctx.getSettings(),
    logger: ctx.logger,
    health: ctx.webSourceHealth,
    cache: ctx.webSearchCache,
    ...(intentClassifier ? { intentClassifier } : {}),
    isMobile: ctx.isMobile,
  });
}
