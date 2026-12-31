import { formatCitation } from "@core/retrieval";
import { artifactCitationIds } from "@core/chat/artifactCitations";
import { extractAnswerBlocks, keepingPlacedMarkers } from "@core/research/deepResearch";
import { ResearchAnswer } from "@core/answer";
import { ContextDiagnostics, WebSourceSelectionDiagnostics } from "@core/diagnostics";
import { MAX_PROMPT_SYSTEM_CHARS } from "@core/diagnosticsPromptTypes";
import { MAX_TRACED_WEB_SEARCHES } from "@core/diagnosticsWeb";
import { RetrievedChunk, SourceReference } from "@core/model";
import {
  classifyPromptIntent,
  dropEmptyTableColumns,
  estimateTextTokens,
  extractFollowUpQuestions,
  IMAGE_TOKEN_ESTIMATE,
  normalizeCitationDensityWithDiagnostics,
  summarizeSubAgentTelemetry,
  thinkingWorkLimits,
  pageToolSetFor,
  turnPageQuestion,
} from "@core/research";
import { DEFAULT_RESEARCH_PRESET } from "@core/research/deepResearch";
import { buildThinkingResearchPrompt } from "@core/research";
import { isWebQueryIntent, isWebQueryRecency } from "@core/web";
import { ResearchStreamEvent } from "@application/contracts/research";
import { resolveArtifactCitations, selectRunEvidence } from "@application/sources";
import type { WebSearchOptions } from "@application/ports";
import {
  ASK_CLARIFICATION_TOOL,
  INDEX_SEARCH_TOOL,
  SUB_AGENT_TOOL,
  type ModelRoundDelta,
  WEB_FETCH_TOOL,
  WEB_LOAD_TOOL,
} from "@core/agent";
import {
  AskClarificationTool,
  clarificationAllowed,
  type ClarificationRecorder,
} from "../clarificationTool";
import { subAgentRoundHooks } from "../subAgentRoundHooks";
import { createAsyncEventChannel } from "@application/AsyncEventChannel";
import { ThinkingResearchRunner, ThinkingResearchFailure } from "../ThinkingResearchRunner";
import {
  ResearchExecutionContext,
  ResearchStrategy,
  ResearchStrategyDeps,
  ResearchStrategyOutcome,
} from "./ResearchStrategy";
import {
  citationOccurrencesFromText,
  citationIdsFromText,
  dedupeEvidence,
  expandShortWebCitations,
  mergeCitationRemovalCounts,
  mergeCitations,
  normalizeCitationTokens,
  removeUnknownCitationTokens,
  webUrlEvidenceIndex,
} from "./citations";
import { verifyCitations } from "./citationVerification";
import { answerFromCleanContext } from "./thinkingCleanAnswer";
import { buildAnswerDiagnostics } from "./answerDiagnostics";
import { createRunPictures, figureResolver, settleAnswerFigures } from "./thinkingImages";
import { attachmentPictureLoader, registerAttachedImages } from "./attachedImages";

import {
  thinkingBudgets,
  createEmptyContextDiagnostics,
  semanticDegradationWarning,
} from "./ResearchDiagnostics";

interface ThinkingRunResult {
  result: Awaited<ReturnType<ThinkingResearchRunner["run"]>>;
  answer: ResearchAnswer;
  diagnostics?: ContextDiagnostics;
}

/**
 * Tool-driven research path: lets a capable model gather evidence through a tool
 * loop and produce its own answer. Owns its happy path (status → live deltas →
 * context → complete); on failure it returns control to the dispatcher so a
 * deterministic fallback can still produce a diagnostic report.
 */
export class ThinkingResearchStrategy implements ResearchStrategy {
  constructor(private readonly deps: ResearchStrategyDeps) {}

  async *execute(
    ctx: ResearchExecutionContext,
  ): AsyncGenerator<ResearchStreamEvent, ResearchStrategyOutcome> {
    yield { type: "status", message: "Synthesizing answer..." };
    const liveEvents = createAsyncEventChannel<ResearchStreamEvent>();
    const thinkingPromise = this.run(ctx, (event) => liveEvents.push(event)).finally(() => {
      liveEvents.close();
      this.deps.pdfPages?.renderer.release?.();
    });
    for await (const event of liveEvents) yield event;
    const thinking = await thinkingPromise;
    if (thinking.result.ok) {
      if (thinking.diagnostics) yield { type: "context", diagnostics: thinking.diagnostics };
      yield { type: "complete", answer: thinking.answer };
      return { kind: "completed" };
    }
    if (thinking.result.reason === "cancelled") return { kind: "cancelled" };
    return {
      kind: "failed",
      failure: thinking.result,
      answer: thinking.answer,
      diagnostics: thinking.diagnostics,
    };
  }

  private async run(
    ctx: ResearchExecutionContext,
    onEvent: (event: ResearchStreamEvent) => void,
  ): Promise<ThinkingRunResult> {
    const { request, question, searchMode, policy, indexDescription } = ctx;
    const level = request.thinkingLevel ?? DEFAULT_RESEARCH_PRESET;
    const maxRounds = thinkingWorkLimits(level).rounds;
    const assembled = this.deps.contextAssembler
      ? await this.deps.contextAssembler.assemble({
          question,
          contextMode: request.contextMode ?? "include",
          contextPaths: request.contextPaths ?? [],
          includeActiveFile: false,
          chatHistory: request.chatHistory,
          contextLimitTokens: this.deps.contextLimitTokens,
          reservedOutputTokens: this.deps.reservedOutputTokens,
          evidenceLimit: this.deps.evidenceLimit,
          largeAttachmentsAsReferences: this.deps.noteTools !== undefined,
          graph: {
            enabled: false,
            includeBacklinks: false,
            expandFilteredContextThroughLinks: false,
            depth: 1,
          },
        })
      : undefined;
    let activeNoteEvidence: RetrievedChunk[] = [];
    if (request.includeActiveFile && request.activeFilePath && this.deps.noteTools) {
      try {
        const activeResult = await this.deps.noteTools.execute({
          id: "active-note-prefetch",
          name: "get_active_note",
          arguments: {},
        });
        if (activeResult.ok) {
          const parsed = JSON.parse(activeResult.result) as unknown;
          if (isChunkList(parsed)) {
            activeNoteEvidence = parsed.chunks.map((chunk) => ({
              id: chunk.id,
              text: chunk.text,
              score: 1,
              contentHash: chunk.id,
              source: chunk.evidenceSource,
              readDirectly: true,
            }));
          }
        }
      } catch {
        activeNoteEvidence = [];
      }
    }

    const searchProvider = this.deps.searchProvider?.scoped?.() ?? this.deps.searchProvider;
    const webSourceSelections: WebSourceSelectionDiagnostics[] = [];
    let omittedWebSourceSelections = 0;
    const pictures = createRunPictures(level, this.deps.pictures, this.deps.chatImages);
    const remoteImageSearchAllowed =
      searchMode === "webOnly" ||
      searchMode === "indexAndWeb" ||
      classifyPromptIntent({ question, requiredTools: policy.requiredTools }).showImages;
    const created = this.deps.toolsetFactory({
      availability: {
        searchMode,
        noteAccess: this.deps.noteTools !== undefined,
        activeFileAccess: this.deps.noteTools !== undefined && request.includeActiveFile === true,
        noteMutationAccess: this.deps.noteTools?.mutationEnabled() === true,
        retrieverAvailable: this.deps.retriever !== undefined,
        webProviderAvailable: searchProvider !== undefined,
      },
      noteTools: this.deps.noteTools,
      retriever: this.deps.retriever,
      urlStatusChecker: this.deps.urlStatusChecker,
      indexSourcePaths: request.contextPaths,
      searchProvider,
      webPageReader: this.deps.webPageReader,
      ...(this.deps.webPages ? { webPages: this.deps.webPages } : {}),
      pageToolSet: pageToolSetFor(level),
      pageQuestion: turnPageQuestion(question, request.chatHistory),
      web: ctx.retrieval.web,
      onWebSourceSelection: (selection) => {
        if (webSourceSelections.length < MAX_TRACED_WEB_SEARCHES) {
          webSourceSelections.push(selection);
        } else {
          omittedWebSourceSelections += 1;
        }
      },
      ...(remoteImageSearchAllowed && this.deps.imageSearch
        ? { imageSearch: this.deps.imageSearch }
        : {}),
      ...(this.deps.documentImages ? { documentImages: this.deps.documentImages } : {}),
      ...(pictures ? { images: pictures.images } : {}),
      ...(this.deps.imageCopyLoader
        ? {
            imageCopyLoader: attachmentPictureLoader(
              this.deps.imageCopyLoader,
              this.deps.chatImages,
            ),
          }
        : {}),
      ...(this.deps.pdfPages ? { pdfPages: this.deps.pdfPages } : {}),
      ...(this.deps.pdfResponseBytes ? { pdfResponseBytes: this.deps.pdfResponseBytes } : {}),
      ...(request.subAgentDelegator && request.subAgentParent
        ? { subAgentDelegator: request.subAgentDelegator, subAgentParent: request.subAgentParent }
        : {}),
      ...(request.subAgentParent && request.subAgentMapSources
        ? { subAgentMapSources: request.subAgentMapSources }
        : {}),
      vaultWriter: this.deps.vaultWriter,
      downloadFolder: this.deps.downloadFolder,
      ...(request.mcp ? { mcp: request.mcp, mcpEvidence: true } : {}),
    });
    const clarification: ClarificationRecorder = {};
    if (clarificationAllowed(request.chatHistory)) {
      created.tools.register(new AskClarificationTool(clarification));
    }
    const effectivePolicy =
      request.forceSubAgent === true && created.tools.has(SUB_AGENT_TOOL)
        ? { ...policy, requiredTools: Object.freeze([...policy.requiredTools, SUB_AGENT_TOOL]) }
        : policy;
    const attached = registerAttachedImages(
      created.artifacts,
      ctx.userImages ?? [],
      this.deps.pictures ? request.earlierAttachments : [],
    );
    const promptAssemblyIssues: string[] = [];
    const subAgentSessions = created.tools.has(SUB_AGENT_TOOL)
      ? await request.subAgentParent?.listSessions?.().catch(() => undefined)
      : undefined;
    const { messages, systemSections } = buildThinkingResearchPrompt({
      systemPromptAdditions: this.deps.systemPromptAdditions,
      question,
      chatHistory: request.chatHistory,
      requiredTools: effectivePolicy.requiredTools,
      explicitEvidence: [...(assembled?.explicitEvidence ?? []), ...activeNoteEvidence],
      conversationRegistry: request.conversationRegistry,
      ...(subAgentSessions ? { subAgentSessions } : {}),
      attachedFiles: assembled?.attachments,
      userImages: attached.userImages,
      attachedImages: attached.attachedImages,
      toolContext: {
        availableTools: created.tools.definitions().map((d) => d.function.name),
        indexDescription: indexDescription?.text,
        parallelToolCalls: effectivePolicy.parallelToolCalls,
        pageScope: created.tools.pageScope(INDEX_SEARCH_TOOL),
        pageToolSet: created.tools.pageToolSet(),
        ...(created.tools.pageContent() ? { pageContent: created.tools.pageContent() } : {}),
        ...(request.mcp ? { mcpSources: request.mcp.sources(), mcpEvidence: true } : {}),
      },
      onAssemblyIssue: (issue) => {
        promptAssemblyIssues.push(
          `Prompt section "${issue.sectionId}" reported ${issue.code} (${issue.detail}); ` +
            `${issue.dropped ? "the section was dropped" : "the section was kept"}.`,
        );
      },
    });
    const storedSections = systemSections.filter((mark) => mark.start < MAX_PROMPT_SYSTEM_CHARS);
    const estimatedTokens =
      estimateTextTokens(messages.map((message) => message.content).join("\n")) +
      estimateTextTokens(JSON.stringify(created.tools.definitions())) +
      attached.userImages.length * IMAGE_TOKEN_ESTIMATE +
      (this.deps.reservedOutputTokens ?? 0);
    const maxResultChars = resolveThinkingMaxResultChars({
      contextLimitTokens: this.deps.contextLimitTokens,
      usedTokens: estimatedTokens,
    });
    const modelRound = this.deps.modelRound ?? this.deps.modelRoundFactory(this.deps.chatModel);
    const streamDelta = (delta: ModelRoundDelta, round: number): void =>
      onEvent(
        delta.type === "text"
          ? { type: "checkpoint-delta", checkpointId: `round-${round}`, round, content: delta.text }
          : {
              type: "reasoning",
              segmentId: delta.segmentId ?? `reasoning-${round}`,
              content: delta.text,
            },
      );
    const classifyRound = (round: number, classification: "intermediate" | "final"): void =>
      onEvent({
        type: classification === "final" ? "checkpoint-promote" : "checkpoint-complete",
        checkpointId: `round-${round}`,
        round,
      });
    const roundHooks = request.subAgentParent
      ? subAgentRoundHooks(
          request.subAgentParent,
          created.evidence,
          request.subAgentMapSources ? { batches: request.subAgentMapSources.batches } : {},
        )
      : undefined;
    const explicitEvidence = [...(assembled?.explicitEvidence ?? []), ...activeNoteEvidence];
    const registryEvidence = request.conversationRegistry?.relevantEvidence ?? [];
    let result: Awaited<ReturnType<ThinkingResearchRunner["run"]>>;
    if (this.deps.contextLimitTokens && estimatedTokens > this.deps.contextLimitTokens) {
      result = emptyThinkingFailure("context-limit-exceeded", maxResultChars);
    } else {
      result = await new ThinkingResearchRunner({
        modelRound,
        model: this.deps.chatModelName,
        messages,
        tools: created.tools,
        policy: effectivePolicy,
        maxResultChars,
        maxRounds,
        finalAnswerRound: true,
        temperature: this.deps.chatOptions.temperature,
        maxTokens: this.deps.chatOptions.maxTokens,
        reasoning: this.deps.reasoning,
        signal: request.signal,
        endingTool: ASK_CLARIFICATION_TOOL,
        onDelta: streamDelta,
        onRoundClassified: classifyRound,
        onRoundStart: (round, limit) => onEvent({ type: "round", round, limit }),
        onRoundEnd: (round, limit, usage) => onEvent({ type: "round", round, limit, ...usage }),
        onToolCall: (id, name, label, round, args) =>
          onEvent({
            type: "tool-call-start",
            id,
            name,
            label: request.mcp?.labelOf(name, args) ?? label,
            round,
            args,
            ...(name === WEB_FETCH_TOOL || name === WEB_LOAD_TOOL
              ? { fetchTargets: resolveFetchTargets(args, created.evidence) }
              : {}),
            ...(name === "search_web"
              ? { searchSources: resolveSearchSources(args, searchProvider) }
              : {}),
          }),
        onToolResult: (id, ok, resolvedLabel, resultSummary, resultJson) =>
          onEvent({
            type: "tool-call-end",
            id,
            ok,
            resolvedLabel,
            resultSummary,
            resultJson,
          }),
        ...(roundHooks ? { roundHooks } : {}),
        ...(pictures ? { imageDelivery: pictures.queue } : {}),
      }).run();
      result = await answerFromCleanContext({
        result,
        requiredTools: effectivePolicy.requiredTools,
        messages,
        evidence: created.evidence,
        explicitEvidence,
        registryEvidence,
        pageToolSet: created.tools.pageToolSet(),
        ...(roundHooks ? { roundHooks } : {}),
        modelRound,
        model: this.deps.chatModelName,
        temperature: this.deps.chatOptions.temperature,
        maxTokens: this.deps.chatOptions.maxTokens,
        reasoning: this.deps.reasoning,
        signal: request.signal,
        ...(this.deps.translate ? { translate: this.deps.translate } : {}),
        ...(pictures && attached.userImages.length === 0 ? { picturesOutOfView: true } : {}),
        onDelta: streamDelta,
        onRoundClassified: classifyRound,
      });
    }
    const collected = created.evidence.snapshot();
    if (result.ok) {
      await settleAnswerFigures(this.deps, created.artifacts, result.answerText, request.signal);
    }
    const written = extractAnswerBlocks(
      result.ok ? result.answerText : "",
      figureResolver(
        created.artifacts,
        result.ok && result.finalAnswerSource === "clean-synthesis",
        new Set(attached.userImages.map((image) => image.handle)),
      ),
    );
    const presented = result.ok ? [...(created.artifacts.snapshot() ?? []), ...written.blocks] : [];
    const artifacts =
      presented.length > 0
        ? resolveArtifactCitations(
            presented,
            dedupeEvidence([...explicitEvidence, ...collected.evidence, ...registryEvidence]),
          )
        : undefined;
    const snapshot = selectRunEvidence(collected, written.markdown, artifactCitationIds(artifacts));
    const evidence = dedupeEvidence([
      ...explicitEvidence,
      ...snapshot.evidence,
      ...registryEvidence,
    ]);
    const availableCitations = mergeCitations(
      explicitEvidence.map((chunk) => ({ ...formatCitation(chunk.source), id: chunk.id })),
      mergeCitations(
        [...snapshot.citations],
        registryEvidence.map((chunk) => ({ ...formatCitation(chunk.source), id: chunk.id })),
      ),
    );
    const urlToEvidenceId = webUrlEvidenceIndex(evidence);
    const cited = expandShortWebCitations(
      written.markdown,
      evidence.map(({ id }) => id),
    );
    const unverifiedCitations = result.ok
      ? verifyCitations(cited, evidence, { urlToEvidenceId })
      : [];
    const normalized = result.ok
      ? normalizeCitationTokens(cited, urlToEvidenceId, {
          allowUnregisteredWebReferences: false,
        })
      : {
          text: "",
          ids: new Set<string>(),
          webReferences: [],
          collapsedOccurrences: 0,
          collapsedByLabel: {},
          rejectedTokens: [],
        };
    const { webReferences } = normalized;
    const knownIds = new Set(evidence.map((chunk) => chunk.id));
    const webReferenceIds = new Set(webReferences.map((reference) => reference.id));
    const density = normalizeCitationDensityWithDiagnostics(
      removeUnknownCitationTokens(normalized.text, knownIds),
      new Set([...knownIds, ...webReferenceIds]),
    );
    const answerText = keepingPlacedMarkers(
      dropEmptyTableColumns(density.text, cited),
      written.markdown,
    );
    const citedIds = citationIdsFromText(answerText, knownIds);
    const unknownCitationIds = [
      ...new Set([
        ...[...normalized.ids].filter((id) => !knownIds.has(id) && !webReferenceIds.has(id)),
        ...normalized.rejectedTokens,
      ]),
    ];
    const citationOccurrences = citationOccurrencesFromText(answerText, knownIds);
    const citations = availableCitations.filter((citation) => citedIds.has(citation.id));
    const diagnostics =
      assembled?.diagnostics ??
      createEmptyContextDiagnostics(
        request.contextMode ?? "include",
        result.ok ? "thinking" : "instant-fallback",
      );
    diagnostics.executionStrategy = result.ok ? "thinking" : "instant-fallback";
    diagnostics.answer = buildAnswerDiagnostics({
      answerText,
      promptSourceIds: result.ok ? evidence.map((chunk) => chunk.id) : [],
      citationLabels: [...knownIds, ...webReferenceIds],
      collapsedOccurrences: normalized.collapsedOccurrences + density.removedOccurrences,
      collapsedByLabel: mergeCitationRemovalCounts(
        normalized.collapsedByLabel,
        density.removedByLabel,
      ),
      verificationRan: result.ok,
      unknownCitationIds,
      unverifiedCitations,
      citationOccurrences,
    });
    diagnostics.question = question;
    diagnostics.modelName = this.deps.chatModelName;
    diagnostics.modelApiFormat = this.deps.apiFormat;
    diagnostics.searchMode = searchMode;
    if (this.deps.toolCapabilityProbeAudit)
      diagnostics.probeAudit = this.deps.toolCapabilityProbeAudit;
    diagnostics.toolCapabilities = this.deps.toolCapabilities;
    if (this.deps.toolCapabilityProvenance)
      diagnostics.capabilityProvenance = this.deps.toolCapabilityProvenance;
    diagnostics.tools = result.diagnostics;
    const webRequests = searchProvider?.requestTotals?.();
    if (webRequests && webRequests.searches > 0) {
      diagnostics.webRequests = webRequests;
    }
    if (webSourceSelections.length > 0) {
      diagnostics.webSourceSelections = webSourceSelections;
      if (omittedWebSourceSelections > 0) {
        diagnostics.omittedWebSourceSelections = omittedWebSourceSelections;
      }
    }
    for (const warning of promptAssemblyIssues) {
      if (!diagnostics.warnings.includes(warning)) {
        diagnostics.warnings.push(warning);
      }
    }
    const degradation = semanticDegradationWarning(
      result.diagnostics.map((tool) => ({
        semanticError:
          typeof tool.metadata?.semanticError === "string"
            ? tool.metadata.semanticError
            : undefined,
      })),
    );
    if (degradation && !diagnostics.warnings.includes(degradation)) {
      diagnostics.warnings.push(degradation);
    }
    const subAgentTelemetry = summarizeSubAgentTelemetry(result.diagnostics);
    diagnostics.thinking = {
      policyReason: policy.reason,
      requiredTools: [...effectivePolicy.requiredTools],
      bootstrapChoice: policy.bootstrapChoice,
      satisfiedTools: result.satisfiedTools,
      repairedTools: result.repairedTools,
      rounds: result.rounds,
      totalCalls: result.totalCalls,
      duplicateCalls: result.duplicateCalls,
      ...(!result.ok ? { fallbackReason: result.reason } : {}),
      ...(result.ok && result.finalAnswerSource
        ? { finalAnswerSource: result.finalAnswerSource }
        : {}),
      duplicatedCost: !result.ok,
      capabilityProvenance: this.deps.toolCapabilityProvenance,
      ...(unknownCitationIds.length > 0 ? { unknownCitationIds } : {}),
      ...(unverifiedCitations.length > 0 ? { unverifiedCitations } : {}),
      phases: result.phases,
      promptDeltas: result.promptRounds,
      ...(storedSections.length > 0 ? { promptSections: storedSections } : {}),
      reasoningSegments: result.reasoningSegments,
      stopReasons: result.stopReasons,
      budgets: thinkingBudgets(result.totalResultChars, result.maxResultChars, maxRounds),
      ...(subAgentTelemetry.subAgents ? { subAgents: subAgentTelemetry.subAgents } : {}),
      ...(subAgentTelemetry.mapSources ? { mapSources: subAgentTelemetry.mapSources } : {}),
      ...(result.contextAging ? { contextAging: result.contextAging } : {}),
    };
    if (this.deps.reasoningDiagnostics) {
      diagnostics.reasoning = {
        ...this.deps.reasoningDiagnostics,
        ...(this.deps.reasoning?.effort ? { configuredEffort: this.deps.reasoning.effort } : {}),
        summaryRequested: this.deps.reasoning?.summary === "auto",
        reasoningItemCount: result.reasoningItemCount,
        continuationRounds: result.continuationRounds,
        ...result.usage,
      };
    }
    if (indexDescription) diagnostics.indexDescription = { ...indexDescription.diagnostics };
    if (request.mcp) diagnostics.mcp = request.mcp.diagnostics();
    const unfinalizedAnswer: ResearchAnswer = {
      question,
      answer: answerText,
      citations,
      evidence,
      ...(webReferences.length > 0 ? { webReferences } : {}),
      ...(request.includeContextDiagnostics === true ? { contextDiagnostics: diagnostics } : {}),
      followUpQuestions: result.ok ? extractFollowUpQuestions(answerText) : [],
      ...(artifacts ? { artifacts } : {}),
      ...(result.ok && clarification.clarification
        ? { clarification: clarification.clarification }
        : {}),
      createdAt: this.deps.now().toISOString(),
      ...(result.ok && result.answerCut
        ? { isFallback: true as const, fallbackReason: "answer-truncated" }
        : {}),
    };
    const answer = result.ok
      ? (request.finalizeAnswer?.(unfinalizedAnswer) ?? unfinalizedAnswer)
      : unfinalizedAnswer;
    if (result.ok && this.deps.persistFinalAnswer) await this.deps.persistFinalAnswer(answer);
    return {
      result,
      answer,
      diagnostics: request.includeContextDiagnostics ? diagnostics : undefined,
    };
  }
}

export function resolveThinkingMaxResultChars(input: {
  contextLimitTokens?: number;
  usedTokens: number;
}): number {
  const fallback = 80_000;
  if (!input.contextLimitTokens || input.contextLimitTokens <= 0) {
    return fallback;
  }

  const availableTokens = Math.max(0, input.contextLimitTokens - input.usedTokens);
  const targetChars = Math.floor(availableTokens * 4 * 0.25);
  return Math.max(fallback, Math.min(1_000_000, targetChars));
}

function emptyThinkingFailure(
  reason: ThinkingResearchFailure["reason"],
  maxResultChars: number,
): ThinkingResearchFailure {
  return {
    ok: false,
    reason,
    diagnostics: [],
    satisfiedTools: [],
    repairedTools: [],
    rounds: 0,
    totalCalls: 0,
    duplicateCalls: 0,
    phases: [],
    promptRounds: [],
    stopReasons: [],
    maxResultChars,
    totalResultChars: 0,
    reasoningItemCount: 0,
    reasoningSegments: [],
    continuationRounds: 0,
    deliveredResults: [],
    usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0 },
  };
}

function resolveFetchTargets(
  args: Record<string, unknown> | undefined,
  evidence: { resolveWebResult?(resultId: string): { canonicalUrl: string } | undefined },
): string[] {
  const resultIds: unknown[] = Array.isArray(args?.resultIds) ? args.resultIds : [];
  const urls: unknown[] = Array.isArray(args?.urls) ? args.urls : [];
  const addresses = [
    ...resultIds.map((resultId) =>
      typeof resultId === "string"
        ? evidence.resolveWebResult?.(resultId.trim())?.canonicalUrl
        : undefined,
    ),
    ...urls,
  ];
  const sites = addresses.map((address) => {
    if (typeof address !== "string") return "";
    try {
      return new URL(address).hostname;
    } catch {
      return "";
    }
  });
  return sites.some(Boolean) ? sites : [];
}

function resolveSearchSources(
  args: Record<string, unknown> | undefined,
  provider:
    | { searchSourceLabels?(query: string, options?: WebSearchOptions): readonly string[] }
    | undefined,
): string[] {
  const query = typeof args?.query === "string" ? args.query.trim() : "";
  return query && provider?.searchSourceLabels
    ? [...provider.searchSourceLabels(query, searchSourceOptions(args))]
    : [];
}

function searchSourceOptions(args: Record<string, unknown> | undefined): WebSearchOptions {
  return {
    ...(isWebQueryIntent(args?.category) ? { intent: args.category } : {}),
    ...(isWebQueryRecency(args?.recency) ? { recency: args.recency } : {}),
  };
}

function isChunkList(value: unknown): value is {
  chunks: Array<{
    id: string;
    text: string;
    evidenceSource: SourceReference;
  }>;
} {
  if (typeof value !== "object" || value === null) return false;
  const chunks = (value as Record<string, unknown>).chunks;
  return (
    Array.isArray(chunks) &&
    chunks.every(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        typeof (c as Record<string, unknown>).id === "string" &&
        typeof (c as Record<string, unknown>).text === "string",
    )
  );
}
