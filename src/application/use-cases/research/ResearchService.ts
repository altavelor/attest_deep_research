import type { PageExtractor } from "@application/ports/pageExtractor";
import { TokenUsageMeter } from "./TokenUsageMeter";
import { withRunDiagnostics } from "./runDiagnostics";
import { summarizeCompactionWithModel } from "@application/use-cases/chat/ChatCompaction";
import { SearchProvider, type WebPageReader } from "@application/ports/web";
import { VaultWriter } from "@application/ports/vault";
import { ApiFormat, ChatModelProvider, ChatRequest, ModelRoundProvider } from "@core/agent";
import { PageToolSet, ToolCallingCapabilities } from "@core/agent";
import { ResearchAnswer } from "@core/answer";
import type {
  ChatImageOwner,
  ChatImageStore,
  ChatWebPages,
  DocumentImageLookup,
  ImageSearchRegistry,
  PageRenderer,
  PdfPageServices,
  PictureServices,
  McpTurnToolset,
} from "@application/ports";
import {
  ContextIndexDiagnostics,
  IndexDescriptionPromptContext,
  ResearchExecutionStrategy,
  ToolCapabilityProbeAudit,
} from "@core/diagnostics";
import { AnswerSynthesisService, AnswerSynthesisServiceOptions } from "./AnswerSynthesisService";
import {
  ContextAssembler,
  ContextAssembleRequest,
} from "@application/use-cases/chat/ContextAssembler";
import { EvidencePlanner, EvidencePlannerOptions } from "@core/research";
import {
  NoteToolService,
  ResearchToolsetFactory,
  ToolLoopRunner,
} from "@application/research/toolPorts";
import { VaultResearchPipeline } from "./VaultResearchPipeline";
import { WebResearchPipeline } from "./WebResearchPipeline";
import {
  ResearchRequest,
  ResearchRetriever,
  ResearchSearchMode,
  ResearchStreamEvent,
  QueryExpansion,
  UrlStatusChecker,
} from "@application/contracts/research";
import { ConversationEngine } from "@application/contracts/conversationView";
import { ChatDisplayMessage, ConversationCompactionSummary } from "@core/conversation";
import {
  pageToolSetFor,
  resolveResearchExecutionPolicy,
  researchModeRetrievalParameters,
} from "@core/research";
import { ThinkingResearchFailure } from "./ThinkingResearchRunner";
import { resolveSearchMode } from "./strategies/searchMode";
import { ResearchExecutionContext, ResearchStrategyDeps } from "./strategies/ResearchStrategy";
import { ThinkingResearchStrategy } from "./strategies/ThinkingResearchStrategy";
import type { AnswerTranslate } from "./pseudoToolCallCleanup";
import { InstantResearchStrategy } from "./strategies/InstantResearchStrategy";
import { loadUserImages } from "./strategies/attachedImages";
import { DeepResearchStrategy } from "./deep-research";
import type { ResearchLabelsPort } from "@application/ports/researchLabels";
import { DEFAULT_RESEARCH_PRESET, ENGLISH_RESEARCH_LABELS } from "@core/research/deepResearch";
import { SubAgentRunner, type SubAgentRunnerDeps } from "./sub-agent/SubAgentRunner";
import { SubAgentLogger } from "@application/research/subAgentPort";
import type { SubAgentExecutionPort } from "@application/ports/subAgent";
import type { ResearchModeWebParameters } from "@core/research";
import { createSubAgentExecution } from "./sub-agent/subAgentExecution";

export type { ResearchRequest, ResearchRetriever, ResearchSearchMode, ResearchStreamEvent };

export interface ResearchServiceOptions {
  retriever?: ResearchRetriever;
  chatModel: ChatModelProvider;
  chatModelName: string;
  systemPromptAdditions?: string;
  chatOptions?: Pick<ChatRequest, "temperature" | "maxTokens">;
  searchProvider?: SearchProvider;
  webPageReader?: WebPageReader;
  webPages?: ChatWebPages;
  imageSearch?: ImageSearchRegistry;
  documentImages?: DocumentImageLookup;
  picturesAvailable?: boolean;
  pictureServices?: PictureServices;
  pdfPages?: PdfPageServices;
  pageRenderer?: PageRenderer;
  chatImages?: { store: ChatImageStore; owner: ChatImageOwner };
  pdfResponseBytes?: number;
  urlStatusChecker?: UrlStatusChecker;
  queryExpansion?: QueryExpansion;
  contextAssembler?: ContextAssembler;
  graphContext?: ContextAssembleRequest["graph"];
  evidenceLimit?: number;
  evidencePlanner?: EvidencePlannerOptions;
  contextLimitTokens?: number;
  temperature?: number;
  now?: () => Date;
  persistFinalAnswer?: (answer: ResearchAnswer) => void | Promise<void>;
  noteTools?: NoteToolService;

  vaultWriter?: VaultWriter;

  downloadFolder?: string;

  toolsetFactory: ResearchToolsetFactory;
  pageExtractorFactory?: (chatModel: ChatModelProvider) => PageExtractor;
  pageReaderChatModel?: ChatModelProvider;

  runToolLoop: ToolLoopRunner;
  translate?: AnswerTranslate;

  modelRoundFactory: (chatModel: ChatModelProvider) => ModelRoundProvider;
  toolsEnabled?: boolean;
  getIndexStatus?: () => ContextIndexDiagnostics;
  indexDescription?: IndexDescriptionPromptContext;
  toolCapabilities?: ToolCallingCapabilities;
  toolCapabilityProvenance?: Record<string, string>;
  toolCapabilityProbeAudit?: ToolCapabilityProbeAudit;
  apiFormat?: ApiFormat;
  modelRound?: ModelRoundProvider;
  reasoning?: { enabled: boolean; effort?: string; summary: "off" | "auto" };
  reasoningDiagnostics?: AnswerSynthesisServiceOptions["reasoningDiagnostics"];

  subAgentLogger?: SubAgentLogger;
  researchTimer?: (delayMs: number, callback: () => void) => () => void;
  researchLabels?: ResearchLabelsPort;
}

const DEFAULT_EVIDENCE_LIMIT = 8;
const DEFAULT_TEMPERATURE = 0.2;

/**
 * Coordinates a single research turn. The actual work is delegated to two
 * isolated strategies — {@link ThinkingResearchStrategy} (tool-driven) and
 * {@link InstantResearchStrategy} (deterministic) — while this service owns only
 * the policy decision and the cross-strategy fallback from thinking to instant.
 */
export class ResearchService implements ConversationEngine {
  private readonly vaultPipeline: VaultResearchPipeline;
  private readonly answerSynthesis: AnswerSynthesisService;
  private readonly evidenceLimit: number;
  private readonly chatModel: ChatModelProvider;
  private readonly chatModelName: string;
  private readonly chatOptions: Pick<ChatRequest, "temperature" | "maxTokens">;
  private readonly indexDescription?: IndexDescriptionPromptContext;
  private readonly toolCapabilities: ToolCallingCapabilities;
  private readonly apiFormat?: ApiFormat;

  private readonly thinking: ThinkingResearchStrategy;
  private readonly instant: InstantResearchStrategy;
  private readonly deep: DeepResearchStrategy;
  private readonly subAgentRunnerDeps: SubAgentRunnerDeps;
  private readonly subAgentSources: Pick<
    ResearchServiceOptions,
    "noteTools" | "retriever" | "searchProvider" | "webPageReader" | "urlStatusChecker" | "webPages"
  >;
  private readonly now: () => Date;
  private readonly chatImages: ResearchServiceOptions["chatImages"];

  private readonly usage: TokenUsageMeter;

  /** Set when this run keeps its web pages to itself instead of using the chat index. */
  readonly keepsPagesOfRun: boolean;

  constructor(unmetered: ResearchServiceOptions) {
    this.keepsPagesOfRun = unmetered.webPages?.direct === true;
    this.usage = new TokenUsageMeter(unmetered.now);
    const options: ResearchServiceOptions = {
      ...unmetered,
      chatModel: this.usage.chatModel(unmetered.chatModel),
      ...(unmetered.modelRound
        ? { modelRound: this.usage.roundProvider(unmetered.modelRound) }
        : {}),
    };
    const evidenceLimit = options.evidenceLimit ?? DEFAULT_EVIDENCE_LIMIT;
    const pageExtractor = options.pageExtractorFactory?.(
      this.usage.chatModel(unmetered.pageReaderChatModel ?? unmetered.chatModel, "extraction"),
    );
    const toolsetFactory: ResearchToolsetFactory = pageExtractor
      ? (toolset) => options.toolsetFactory({ pageExtractor, ...toolset })
      : options.toolsetFactory;
    const now = options.now ?? (() => new Date());
    const chatOptions = {
      temperature: options.chatOptions?.temperature ?? options.temperature ?? DEFAULT_TEMPERATURE,
      maxTokens: options.chatOptions?.maxTokens,
    };
    const toolCapabilities = options.toolCapabilities ?? {
      calls: false,
      choiceRequired: false,
      choiceSpecific: false,
      parallelCalls: false,
    };

    this.evidenceLimit = evidenceLimit;
    this.chatModel = options.chatModel;
    this.chatModelName = options.chatModelName;
    this.chatOptions = chatOptions;
    this.indexDescription = options.indexDescription;
    this.toolCapabilities = toolCapabilities;
    this.apiFormat = options.apiFormat;
    this.chatImages = options.chatImages;

    this.vaultPipeline = new VaultResearchPipeline({
      retriever: options.retriever,
      queryExpansion: options.queryExpansion,
      evidenceLimit,
    });
    const webPipeline = new WebResearchPipeline({
      searchProvider: options.searchProvider,
      evidenceLimit,
    });
    this.answerSynthesis = new AnswerSynthesisService({
      chatModel: options.chatModel,
      modelRound: options.modelRound,
      reasoning: options.reasoning,
      reasoningDiagnostics: options.reasoningDiagnostics,
      chatModelName: options.chatModelName,
      systemPromptAdditions: options.systemPromptAdditions,
      chatOptions,
      contextLimitTokens: options.contextLimitTokens,
      now,
      persistFinalAnswer: options.persistFinalAnswer,
      noteTools: options.noteTools,
      runToolLoop: options.runToolLoop,
      ...(options.translate ? { translate: options.translate } : {}),
    });

    this.now = now;
    this.subAgentRunnerDeps = {
      toolsetFactory,
      ...(options.searchProvider ? { searchProvider: options.searchProvider } : {}),
      modelRound: unmetered.modelRound ?? unmetered.modelRoundFactory(unmetered.chatModel),
      scopeModelRound: (provider, id) => this.usage.agentRoundProvider(provider, id),
      model: options.chatModelName,
      temperature: chatOptions.temperature,
      maxTokens: chatOptions.maxTokens,
      reasoning: options.reasoning,
      ...(options.subAgentLogger ? { logger: options.subAgentLogger } : {}),
    };
    this.subAgentSources = {
      noteTools: options.noteTools,
      webPages: options.webPages,
      retriever: options.retriever,
      searchProvider: options.searchProvider,
      webPageReader: options.webPageReader,
      urlStatusChecker: options.urlStatusChecker,
    };

    const deps: ResearchStrategyDeps = {
      chatModel: options.chatModel,
      chatModelName: options.chatModelName,
      systemPromptAdditions: options.systemPromptAdditions,
      chatOptions,
      apiFormat: options.apiFormat,
      modelRound: options.modelRound,
      modelRoundFactory: options.modelRoundFactory,
      reasoning: options.reasoning,
      reasoningDiagnostics: options.reasoningDiagnostics,
      contextAssembler: options.contextAssembler,
      graphContext: options.graphContext,
      contextLimitTokens: options.contextLimitTokens,
      reservedOutputTokens: options.chatOptions?.maxTokens,
      evidenceLimit,
      evidencePlanner: new EvidencePlanner(options.evidencePlanner),
      vaultPipeline: this.vaultPipeline,
      webPipeline,
      answerSynthesis: this.answerSynthesis,
      retriever: options.retriever,
      urlStatusChecker: options.urlStatusChecker,
      searchProvider: options.searchProvider,
      webPageReader: options.webPageReader,
      ...(options.imageSearch ? { imageSearch: options.imageSearch } : {}),
      ...(options.documentImages ? { documentImages: options.documentImages } : {}),
      ...(options.picturesAvailable && options.pictureServices
        ? { pictures: options.pictureServices }
        : {}),
      ...(options.vaultWriter && options.pictureServices
        ? { imageCopyLoader: options.pictureServices.loader }
        : {}),
      ...(options.pdfPages ? { pdfPages: options.pdfPages } : {}),
      ...(options.pdfResponseBytes ? { pdfResponseBytes: options.pdfResponseBytes } : {}),
      ...(options.pageRenderer ? { pageRenderer: options.pageRenderer } : {}),
      ...(options.chatImages ? { chatImages: options.chatImages } : {}),
      noteTools: options.noteTools,
      vaultWriter: options.vaultWriter,
      downloadFolder: options.downloadFolder,
      toolsetFactory,
      webPages: options.webPages,
      toolsEnabled: options.toolsEnabled === true && options.noteTools !== undefined,
      modelToolsEnabled: options.toolsEnabled === true,
      toolCapabilities,
      toolCapabilityProvenance: options.toolCapabilityProvenance,
      toolCapabilityProbeAudit: options.toolCapabilityProbeAudit,
      getIndexStatus: options.getIndexStatus,
      indexDescription: options.indexDescription,
      now,
      persistFinalAnswer: options.persistFinalAnswer,
      ...(options.translate ? { translate: options.translate } : {}),
    };
    this.thinking = new ThinkingResearchStrategy(deps);
    this.instant = new InstantResearchStrategy(deps);
    this.deep = new DeepResearchStrategy({
      chatModel: options.chatModel,
      chatModelName: options.chatModelName,
      ...(options.apiFormat ? { apiFormat: options.apiFormat } : {}),
      chatOptions,
      toolCapabilities,
      hasIndex: options.retriever !== undefined,
      hasWeb: options.searchProvider !== undefined,
      ...(options.imageSearch ? { imageSearch: options.imageSearch } : {}),
      now,
      createBranchEngine: () => new SubAgentRunner(this.subAgentRunnerDeps),
      branchSources: this.subAgentSources,
      branchExecution: (web, pageToolSet, mcp) => this.subAgentExecution(web, pageToolSet, mcp),
      ...(options.researchTimer ? { setTimer: options.researchTimer } : {}),
      researchLabels: options.researchLabels ?? { labelsFor: () => ENGLISH_RESEARCH_LABELS },
      onStage: (stage) => this.usage.enter(stage),
    });
  }

  /**
   * Answers one request in its research mode and reports the tokens its model calls used, child
   * runs included, just before the final answer, whose diagnostics get the run total and, for
   * deep research, the usage per stage.
   */
  async *answer(request: ResearchRequest): AsyncIterable<ResearchStreamEvent> {
    this.usage.reset();
    this.usage.trackMainContext(request.research !== undefined || request.mode === "deep-research");
    this.usage.observe(request.onRunMetrics);
    try {
      for await (const event of this.route(request)) {
        if (event.type !== "complete") {
          yield event;
          continue;
        }
        this.usage.observe(undefined);
        const usage = this.usage.total();
        if (usage) yield { type: "usage", ...usage };
        yield { ...event, answer: await withRunDiagnostics(event.answer, this.usage, request) };
      }
    } finally {
      this.usage.observe(undefined);
    }
  }

  private async *route(request: ResearchRequest): AsyncIterable<ResearchStreamEvent> {
    const question = request.question.trim();
    const searchMode = resolveSearchMode(request);
    const mode = request.research
      ? "deep-research"
      : request.forceSubAgent === true
        ? "thinking"
        : (request.mode ?? "instant");
    const modeParameters = researchModeRetrievalParameters(mode);
    const policy = resolveResearchExecutionPolicy({
      mode,
      capabilities: this.toolCapabilities,
      apiFormat: this.apiFormat,
    });
    const indexDescription =
      searchMode === "indexOnly" || searchMode === "indexAndWeb"
        ? this.indexDescription
        : undefined;
    const userImages =
      policy.strategy === "deep-research"
        ? []
        : await loadUserImages(this.chatImages, request.attachments);
    const ctx: ResearchExecutionContext = {
      ...(userImages.length > 0 ? { userImages } : {}),
      request,
      question,
      searchMode,
      policy,
      retrieval: {
        maxQueryVariants: modeParameters.maxQueryVariants,
        evidenceLimit: Math.min(this.evidenceLimit, modeParameters.evidenceLimit),
        web: modeParameters.web,
      },
      indexDescription,
    };

    if (policy.strategy === "deep-research") {
      yield* this.deep.execute(ctx);
      return;
    }

    if (policy.strategy === "thinking") {
      const pageToolSet = pageToolSetFor(request.thinkingLevel ?? DEFAULT_RESEARCH_PRESET);
      request.subAgentParent?.bindExecution(this.subAgentExecution(ctx.retrieval.web, pageToolSet));
    }

    let executionStrategy: ResearchExecutionStrategy = policy.strategy;
    let failedThinkingAttempt: ThinkingResearchFailure | undefined;

    if (policy.strategy === "instant-fallback") {
      yield {
        type: "status",
        message: "Thinking requires tool calling for this model. Using Instant instead.",
      };
    }

    if (policy.strategy === "thinking") {
      const outcome = yield* this.thinking.execute(ctx);
      if (outcome.kind === "completed" || outcome.kind === "cancelled") return;
      const partialEvidence = outcome.answer.evidence ?? [];
      if (partialEvidence.length > 0) {
        yield { type: "status", message: "Synthesizing from partial results…" };
        yield* this.answerSynthesis.synthesize({
          question,
          ...(userImages.length > 0 ? { userImages: userImages.map((image) => image.part) } : {}),
          evidence: partialEvidence,
          citations: outcome.answer.citations ?? [],
          chatHistory: request.chatHistory,
          conversationRegistry: request.conversationRegistry,
          finalizeAnswer: request.finalizeAnswer,
          evidenceLimit: this.evidenceLimit,
          contextDiagnostics:
            request.includeContextDiagnostics === true ? outcome.diagnostics : undefined,
          signal: request.signal,
          fallback: { reason: outcome.failure.reason },
        });
        return;
      }
      failedThinkingAttempt = outcome.failure;
      executionStrategy = "instant-fallback";
    }

    yield* this.instant.execute({ ...ctx, executionStrategy, failedThinkingAttempt });
  }

  async summarizeChatHistoryForCompaction(
    messages: ChatDisplayMessage[],
    existingSummary?: ConversationCompactionSummary,
  ): Promise<ConversationCompactionSummary> {
    return summarizeCompactionWithModel({
      chatModel: this.chatModel,
      model: this.chatModelName,
      messages,
      existingSummary,
      temperature: 0,
      maxTokens: this.chatOptions.maxTokens,
    });
  }

  private subAgentExecution(
    web: ResearchModeWebParameters,
    pageToolSet: PageToolSet,
    mcp?: McpTurnToolset,
  ): SubAgentExecutionPort {
    return createSubAgentExecution({
      runner: this.subAgentRunnerDeps,
      sources: { ...this.subAgentSources, pageToolSet, ...(mcp ? { mcp } : {}) },
      web,
      apiFormat: this.apiFormat,
      now: this.now,
    });
  }
}
