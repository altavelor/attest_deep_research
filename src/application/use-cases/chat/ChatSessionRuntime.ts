import type { McpTurnToolset } from "@application/ports";
import {
  AgentRunDiagnosticCollector,
  type ResearchStreamEvent,
} from "@application/use-cases/research";
import { chatHistoryForPrompt } from "./ChatCompaction";
import { ResearchAnswer } from "@core/answer";
import type { ContextDiagnostics } from "@core/diagnostics";
import type { RunSettingsSnapshot } from "@core/diagnosticsSettingsTypes";
import { runSettingsSnapshot } from "@core/chat/diagnosticsSettings";
import { nextRunRound } from "@core/chat/runRound";
import { isAttestError, toUserMessage } from "@core/errors";
import {
  DEFAULT_RESEARCH_PRESET,
  boundDiagnosticText,
  planModeOf,
} from "@core/research/deepResearch";
import {
  answerMessageId,
  attachAnswerDetailsToLastAssistantMessage,
  attachAnswerUsage,
  attachContextDiagnostics,
  attachResearchReference,
  completeAssistantCheckpoint,
  finalizeLastAssistantReasoning,
  nextAssistantCheckpoint,
  nextAssistantMessage,
  nextAssistantReasoning,
  nextChainSubAgentPhase,
  nextChainReasoningSegment,
  nextChainToolCallEnd,
  nextChainToolCallStart,
  resetLastAssistantContent,
  promoteAssistantCheckpoint,
  stampLastAssistantModel,
} from "@core/conversation";
import {
  bindAnswerToConversationRegistry,
  recordConversationCitationUsages,
  registerConversationEvidence,
  resolveConversationEvidence,
} from "@core/chat/sourceRegistry";
import { artifactCitationIds } from "@core/chat/artifactCitations";
import type { ChatFileBaseline, ChatRepository, ChatStorageError } from "@application/ports/chat";
import { citedWebEvidenceId } from "@application/sources";
import type { SubAgentInspectionPort } from "@application/ports/subAgent";
import { isNonTerminalChatSessionStatus } from "@core/chat/chatSession";
import { boundResearchDepth, type SaveChatInput, type SavedChat } from "@core/chat/savedChat";
import type { ResearchRequest } from "@application/contracts/research";
import { scheduleTimeout } from "@shared";
import { stampRunChain } from "./chainStamping";
import { ChatSubAgents } from "./ChatSubAgents";
import { ChatResearchState, type ResearchPlanEditRequest } from "./ChatResearchState";
import { resolveRunInput } from "./chatSessionSnapshots";
import { finishedReportOf } from "./finishedReportOf";
import { ChatWriteBuffer } from "./ChatWriteBuffer";
import { redactToolEvent } from "./toolEventRedaction";
import { createRunMetricsSink } from "./runMetricsSink";
import type {
  ChatRunRequest,
  ChatSessionChangeKind,
  ChatSessionEnvironment,
  ChatSessionState,
} from "./chatSessionTypes";

const COMMITTED_RESEARCH_EVENTS: ReadonlySet<ResearchStreamEvent["type"]> = new Set([
  "research",
  "delta",
  "usage",
  "complete",
]);

export type ChatSessionWriteSource =
  { base: ChatFileBaseline; chat: SavedChat } | { error: ChatStorageError };

export interface ChatSessionRuntimeHost {
  environment: ChatSessionEnvironment;
  repository: ChatRepository;
  emit(sessionId: string, kind: ChatSessionChangeKind): void;
  saveInput(state: ChatSessionState): SaveChatInput;
}

/**
 * Executes one run of one chat session. It owns the abort controller and the
 * stream iterator, applies every event to the session state under a run fence,
 * and never touches presentation.
 */
export class ChatSessionRuntime {
  private controller: AbortController | null = null;
  private diagnostics: AgentRunDiagnosticCollector | null = null;
  private keptContext: ContextDiagnostics | null = null;
  private runSettings: RunSettingsSnapshot | null = null;
  private fencedRunIds = new Set<string>();
  private readonly writes: ChatWriteBuffer;
  private readonly subAgents: ChatSubAgents;
  private readonly research: ChatResearchState;

  constructor(
    readonly state: ChatSessionState,
    private readonly host: ChatSessionRuntimeHost,
    source?: ChatSessionWriteSource,
  ) {
    const { environment } = host;
    const document = source && "chat" in source ? source : undefined;
    const section = document?.chat.subAgents;
    this.writes = new ChatWriteBuffer({
      repository: host.repository,
      getChatId: () => state.chatId,
      onChatBound: (chatId) => {
        if (state.chatId === null) state.chatId = chatId;
      },
      base: section?.status === "ready" ? section.snapshot : null,
      baseline: document?.base ?? null,
      ...(source && "error" in source ? { initialConflict: source.error } : {}),
      titleOnCreateOnly: true,
      now: () => environment.now(),
      scheduleTimeout: environment.scheduleTimeout ?? scheduleTimeout,
      onStorageError: (error) => environment.logError?.(error),
    });
    this.research = new ChatResearchState({
      state,
      persist: () => this.persist(host.saveInput(state)),
      persistLater: () => this.persistLater(host.saveInput(state)),
    });
    this.subAgents = new ChatSubAgents({
      state,
      ...(environment.createSubAgentSessionManager
        ? { createManager: environment.createSubAgentSessionManager }
        : {}),
      ...(environment.subAgentServices ? { services: environment.subAgentServices } : {}),
      writer: this.writes,
      now: () => environment.now(),
      createId: () => environment.createRunId(),
      logError: (error) => environment.logError?.(error),
      saveRegistry: () => this.persist(host.saveInput(state)),
      onTimelineChanged: () => {
        this.persistLater(host.saveInput(state));
        host.emit(state.sessionId, "sub-agents");
      },
    });
  }

  /**
   * Commits a chat snapshot through the chat's single writer and waits until it is durable.
   * A durable save other than a run start ends the recovered-from-previous lockout of child work.
   */
  async persist(input: SaveChatInput): Promise<void> {
    await this.writes.flushThrough(this.writes.markChatDirty(input), "barrier");
    if (!input.lastRun || !isNonTerminalChatSessionStatus(input.lastRun.status)) {
      this.state.recoveredFromPrevious = false;
    }
  }

  /** Buffers a chat snapshot for the next batched write without waiting for it. */
  persistLater(input: SaveChatInput): void {
    try {
      this.writes.markChatDirty(input);
    } catch (error) {
      this.host.environment.logError?.(error);
    }
  }

  /** Commits a manual edit of the pending research plan of this chat without a run. */
  editResearchPlan(request: ResearchPlanEditRequest): Promise<void> {
    const { environment } = this.host;
    return this.research.editPlan(request, {
      now: environment.now().toISOString(),
      nextDecisionId: `decision-${environment.createRunId()}`,
    });
  }

  /** Closes the children of a terminal parent run before its terminal save. */
  closeSubAgents(runId: string, reason: string): Promise<void> {
    return this.subAgents.closeParentRun(runId, reason);
  }

  subAgentInspection(): SubAgentInspectionPort | null {
    return this.subAgents.inspection();
  }

  /** Fences the writer of a chat being deleted; reopen undoes it when deletion fails. */
  discardWrites(): Promise<void> {
    return this.writes.discard();
  }

  reopenWrites(): void {
    this.writes.reopen();
  }

  /** Releases this chat's sub-agent manager and flushes or drops its writer. */
  async dispose(): Promise<void> {
    await this.subAgents.dispose();
    await this.writes.dispose();
  }

  get abortSignal(): AbortSignal | null {
    return this.controller?.signal ?? null;
  }

  /** Rejects every further event of `runId`, whether or not the iterator stopped. */
  fence(runId: string): void {
    this.fencedRunIds.add(runId);
  }

  isFenced(runId: string): boolean {
    return this.fencedRunIds.has(runId) || this.state.activeRunId !== runId;
  }

  abort(): void {
    this.controller?.abort(new DOMException("Cancelled by user", "AbortError"));
  }

  /**
   * Consumes the research stream until it completes, fails, or is aborted.
   * Resolves with the outcome so the manager can persist it and release the
   * execution slot; it never throws.
   */
  async execute(
    request: ChatRunRequest,
    runId: string,
  ): Promise<{ outcome: "completed" | "failed" | "interrupted"; error?: unknown }> {
    this.controller = new AbortController();
    const { question, mode, forceSubAgent } = resolveRunInput(
      request,
      this.state.chatSettings.researchMode,
    );
    this.runSettings = runSettingsSnapshot(this.state.chatSettings, mode);
    const diagnostics = new AgentRunDiagnosticCollector({
      runId,
      answerId: answerMessageId(runId),
      settings: this.runSettings,
    });
    this.diagnostics = diagnostics;

    const thinkingLevel = this.state.chatSettings.thinkingLevel ?? DEFAULT_RESEARCH_PRESET;
    const subAgents = this.subAgents.beginParentRun(runId, request, mode, thinkingLevel);
    try {
      const service = await this.host.environment.createResearchService(
        this.state.chatSettings,
        this.state.chatId,
        this.controller.signal,
        { mode, thinkingLevel },
      );
      const mcp = this.turnMcpToolset();
      let completed = false;

      for await (const raw of service.answer({
        question,
        forceSubAgent: forceSubAgent || undefined,
        mode,
        ...(mode === "thinking" ? { thinkingLevel } : {}),
        searchMode: this.state.chatSettings.searchMode,
        contextMode: this.state.chatSettings.contextMode ?? "include",
        contextPaths: request.contextPaths.length > 0 ? request.contextPaths : undefined,
        ...attachmentsOfRun(request),
        activeFilePath: request.activeFilePath,
        includeActiveFile: request.includeActiveFile,
        includeContextDiagnostics: request.includeContextDiagnostics,
        chatHistory: chatHistoryForPrompt(request.chatHistory),
        ...(this.host.environment.buildRegistryPromptView
          ? {
              conversationRegistry: this.host.environment.buildRegistryPromptView(
                this.state.sourceRegistry,
                question,
              ),
            }
          : {}),
        finalizeAnswer: (answer: ResearchAnswer) =>
          this.registerAnswerSources(answer, runId, mode, service.keepsPagesOfRun),
        resolveEvidence: (revisionIds) =>
          resolveConversationEvidence(this.state.sourceRegistry, revisionIds),
        signal: this.controller.signal,
        ...(mcp ? { mcp } : {}),
        onRunMetrics: createRunMetricsSink({
          state: this.state,
          isFenced: () => this.isFenced(runId),
          emit: (kind) => this.emit(runId, kind),
        }),
        ...(mode === "deep-research"
          ? {
              researchState: this.research,
              researchDepths: {
                chosen: () => this.state.chatSettings.researchDepth ?? DEFAULT_RESEARCH_PRESET,
                boundTo: (researchId) => boundResearchDepth(this.state.chatSettings, researchId),
                bind: (researchId, preset) => this.research.bindDepth(researchId, preset),
              },
              researchPlanModeOf: (researchId: string) =>
                planModeOf(this.state.chatSettings.researchPlanMode, researchId),
              finishedReport: (researchId: string) =>
                finishedReportOf(this.state.messages, researchId),
              ...(request.research ? { research: request.research } : {}),
            }
          : {}),
        ...(subAgents
          ? {
              subAgentDelegator: subAgents.delegator,
              subAgentParent: subAgents.parent,
              ...(subAgents.mapSources ? { subAgentMapSources: subAgents.mapSources } : {}),
              ...(subAgents.research ? { subAgentResearch: subAgents.research } : {}),
            }
          : {}),
      })) {
        const late = this.isFenced(runId);
        if (late) {
          if (!this.deliversStoppedResearch(runId, mode)) break;
          if (!COMMITTED_RESEARCH_EVENTS.has(raw.type)) continue;
        }
        const event = redactToolEvent(raw, this.host.environment.subAgentServices?.redact);
        diagnostics.record(event);
        if (event.type === "complete" && event.answer.contextDiagnostics) {
          diagnostics.complete(event.answer.contextDiagnostics);
        }
        this.applyEvent(
          event,
          runId,
          request.modelLabel,
          request.includeContextDiagnostics === true,
          late,
        );
        if (late || !this.isFenced(runId)) stampRunChain(this.state, runId);
        if (event.type === "complete") completed = true;
      }

      return { outcome: completed ? "completed" : "interrupted" };
    } catch (error) {
      if (isAbortError(error)) return { outcome: "interrupted" };
      this.host.environment.logError?.(error);
      if (this.keptContext) diagnostics.fail(this.keptContext, failureReason(error));
      return { outcome: "failed", error };
    } finally {
      this.keptContext = null;
      this.runSettings = null;
      this.controller = null;
      this.diagnostics = null;
    }
  }

  private turnMcpToolset(): McpTurnToolset | undefined {
    return this.host.environment.createMcpTurnToolset?.({
      chatSessionId: this.state.sessionId,
      settings: this.state.chatSettings,
    });
  }

  /** Counts a flushed or coalesced presentation update against the active run. */
  recordRender(kind: "markdown" | "coalesced"): void {
    if (kind === "markdown") this.diagnostics?.recordMarkdownRender();
    else this.diagnostics?.recordCoalescedUpdate();
  }

  /** True while a research the user stopped may still deliver the answer of what it had already saved. */
  private deliversStoppedResearch(runId: string, mode: ResearchRequest["mode"]): boolean {
    return (
      mode === "deep-research" &&
      this.state.activeRunId === runId &&
      this.state.status === "stopping"
    );
  }

  private registerAnswerSources(
    answer: ResearchAnswer,
    runId: string,
    mode: ResearchRequest["mode"],
    keepsPagesOfRun: boolean,
  ): ResearchAnswer {
    if (this.isFenced(runId) && !this.deliversStoppedResearch(runId, mode)) return answer;
    const assistantMessage = this.state.messages
      .filter((message) => message.role === "assistant")
      .at(-1);
    const messageId = assistantMessage?.id ?? assistantMessage?.createdAt ?? answer.createdAt;
    const registered = registerConversationEvidence(
      this.state.sourceRegistry,
      answer.evidence ?? [],
      answer.createdAt,
    );
    const boundAnswer = bindAnswerToConversationRegistry(
      answer,
      registered.registry,
      registered.revisionIdByEvidenceId,
    );
    this.state.sourceRegistry = recordConversationCitationUsages(
      registered.registry,
      messageId,
      boundAnswer.answer,
      undefined,
      artifactCitationIds(boundAnswer.artifacts),
    );
    const { environment } = this.host;
    if (this.state.chatId !== null && environment.webPages && !keepsPagesOfRun) {
      const cited = new Set<string>();
      for (const chunk of boundAnswer.evidence ?? []) {
        if (chunk.source.kind !== "web") continue;
        const id = citedWebEvidenceId(chunk.source);
        if (id) cited.add(id);
      }
      if (cited.size > 0) {
        void environment.webPages
          .open(this.state.chatId)
          .markCited([...cited])
          .catch((error: unknown) => environment.logError?.(error));
      }
    }
    return boundAnswer;
  }

  private applyEvent(
    event: ResearchStreamEvent,
    runId: string,
    modelLabel: string,
    keepContext: boolean,
    late: boolean,
  ): void {
    if (!late && this.isFenced(runId)) return;

    if (event.type === "status") {
      this.state.progressLabel = event.message;
      this.emit(runId, "progress");
      return;
    }

    if (event.type === "context") {
      if (!keepContext) return;
      this.keptContext = event.diagnostics;
      if (this.runSettings) event.diagnostics.settings ??= this.runSettings;
      this.state.messages = attachContextDiagnostics(this.state.messages, event.diagnostics);
      return;
    }

    if (event.type === "usage") {
      this.state.messages = attachAnswerUsage(this.state.messages, event);
      return;
    }

    if (event.type === "round") {
      this.state.round = nextRunRound(this.state.round, event);
      this.emit(runId, "metrics");
      return;
    }

    if (event.type === "research-activity") {
      this.state.researchActivity = event.activity;
      this.emit(runId, "progress");
      return;
    }

    if (event.type === "delta") {
      this.state.messages = nextAssistantMessage(this.state.messages, event.content);
      this.emit(runId, "answer-text");
      return;
    }

    if (event.type === "reasoning") {
      const withReasoning = nextAssistantReasoning(
        this.state.messages,
        event.segmentId,
        event.content,
      );
      this.state.messages = nextChainReasoningSegment(
        withReasoning,
        event.segmentId,
        event.content,
      );
      this.emit(runId, "active-message");
      return;
    }

    if (event.type === "tool-call-start") {
      this.state.messages = nextChainToolCallStart(
        this.state.messages,
        event.id,
        event.name,
        event.label,
        event.args,
        event.parentId,
        event.fetchTargets,
        event.searchSources,
        this.host.environment.now().getTime(),
      );
      this.emit(runId, "active-message");
      return;
    }

    if (event.type === "tool-call-end") {
      this.state.messages = nextChainToolCallEnd(
        this.state.messages,
        event.id,
        event.ok,
        event.resolvedLabel,
        event.resultSummary,
        event.resultJson,
        event.parentId,
        this.host.environment.now().getTime(),
      );
      this.emit(runId, "active-message");
      return;
    }

    if (event.type === "sub-agent-phase") {
      this.state.messages = nextChainSubAgentPhase(
        this.state.messages,
        event.parentId,
        event.phase,
      );
      this.emit(runId, "active-message");
      return;
    }

    if (event.type === "checkpoint-delta") {
      this.state.messages = nextAssistantCheckpoint(
        this.state.messages,
        event.checkpointId,
        event.round,
        event.content,
      );
      this.emit(runId, "active-message");
      return;
    }

    if (event.type === "checkpoint-complete") {
      this.state.messages = completeAssistantCheckpoint(this.state.messages, event.checkpointId);
      this.emit(runId, "active-message");
      return;
    }

    if (event.type === "checkpoint-promote") {
      this.state.messages = promoteAssistantCheckpoint(this.state.messages, event.checkpointId);
      this.emit(runId, "active-message");
      return;
    }

    if (event.type === "research") {
      this.state.messages = attachResearchReference(this.state.messages, event.reference);
      this.emit(runId, "messages");
      return;
    }

    if (event.type === "answer-reset") {
      this.state.messages = resetLastAssistantContent(this.state.messages);
      this.emit(runId, "messages");
      return;
    }

    const finalAnswer = event.answer;
    this.state.lastAnswer = finalAnswer;
    this.state.messages = finalizeLastAssistantReasoning(this.state.messages);
    this.state.messages = stampLastAssistantModel(this.state.messages, modelLabel);
    this.state.messages = attachAnswerDetailsToLastAssistantMessage(this.state.messages, {
      finalAnswer,
      ...finalAnswer,
      ...(finalAnswer.isFallback
        ? { isFallback: true as const, fallbackReason: finalAnswer.fallbackReason }
        : {}),
    });
    this.emit(runId, "answer");
    this.emit(runId, "messages");
  }

  private emit(runId: string, kind: ChatSessionChangeKind): void {
    if (this.isFenced(runId)) return;
    this.host.emit(this.state.sessionId, kind);
  }
}

/** The pictures of the question being run and those of the questions before it. */
function attachmentsOfRun(
  request: ChatRunRequest,
): Pick<ResearchRequest, "attachments" | "earlierAttachments"> {
  const earlier = request.chatHistory.flatMap((message) => message.attachments ?? []);
  return {
    ...(request.attachments?.length ? { attachments: request.attachments } : {}),
    ...(earlier.length > 0 ? { earlierAttachments: earlier } : {}),
  };
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function failureReason(error: unknown): string {
  const reason = isAttestError(error) ? error.details?.reason : undefined;
  const message = toUserMessage(error);
  return boundDiagnosticText(typeof reason === "string" ? `${message} (${reason})` : message);
}
