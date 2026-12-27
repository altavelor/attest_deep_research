import type { ClarificationReply } from "@core/answer";
import { Notice } from "obsidian";

import {
  AttachmentMoveError,
  chatHistoryForPrompt,
  resolveRunInput,
} from "@application/use-cases/chat";
import type { ChatRunRequest, ChatRunStartResult } from "@application/use-cases/chat";
import { ResearchService } from "@application/use-cases/research";
import {
  checkPlanReplacementAdmission,
  planInstructionLengthRefusal,
  planReplacementBudgetRefusal,
} from "@application/use-cases/research/deep-research";
import {
  estimateResearchRequestTokens,
  IMAGE_TOKEN_ESTIMATE,
  type ResearchMode,
} from "@core/research";
import { MAX_ATTACHMENTS_PER_MESSAGE, type ChatAttachment } from "@core/chat/chatAttachment";
import { ChatDisplayMessage } from "@core/conversation";
import type { Translate } from "@adapters/i18n";
import type { ResearchSectionView, ResearchTurnInput } from "@core/research/deepResearch";
import type { ClarificationReplyOutcome } from "../clarificationCard";
import { ChatHistoryCompactor } from "./ChatHistoryCompactor";

interface ThinkingTurnOptions {
  thinking?: true;
  clarificationReply?: ClarificationReply;
}

export interface ResearchQuestionControllerOptions {
  getSessionId(): string;
  isSessionDisplayed(sessionId: string): boolean;
  getQuestionInput(): string;
  clearQuestionInput(): void;
  getMessages(sessionId: string): ChatDisplayMessage[];
  getResearchMode(sessionId: string): ResearchMode | undefined;
  getResearchState(sessionId: string): ResearchSectionView;
  setMessages(sessionId: string, messages: ChatDisplayMessage[]): void;
  getModelInputValue(): string;
  getCurrentModel(sessionId: string): string;
  getCurrentModelLabel(sessionId: string): string;
  getContextLimitTokens(sessionId: string): number | undefined;
  getReservedOutputTokens(sessionId: string): number | undefined;
  isRunning(): boolean;
  updateChatModel(sessionId: string, model: string): Promise<void>;
  saveCurrentChat(sessionId: string): Promise<void>;
  createResearchService(sessionId: string): ResearchService;
  startRun(sessionId: string, request: ChatRunRequest): Promise<ChatRunStartResult>;
  stopRun(): void;
  getActiveFilePath(): string | undefined;
  shouldIncludeActiveFileContext(): boolean;
  shouldIncludeContextDiagnostics(): boolean;
  getContextPaths(sessionId: string): string[];
  /** The chips of a session as they are attached, before folders are expanded. */
  getAttachedPaths(sessionId: string): string[];
  /** Removes the chips a request took with it. */
  clearContextPaths(sessionId: string, sent: readonly string[]): void;
  /** The pictures waiting in the composer of a session. */
  getAttachments?(sessionId: string): readonly ChatAttachment[];
  /** Keeps the files of pictures being sent until the returned release is called. */
  holdAttachments?(sessionId: string, taken: readonly ChatAttachment[]): () => void;
  /** Takes the pictures a request took with it off the composer. */
  clearAttachments?(sessionId: string, sent: readonly ChatAttachment[]): void;
  /** Why this model in this research mode cannot take pictures, or null when it can. */
  getImageRefusal?(model: string, mode: ResearchMode | undefined): string | null;
  /** Pending while files are still being copied into the session's request. */
  settleContextPaths?(sessionId: string): Promise<void> | undefined;
  getSearchUnavailableMessage(): string | null;
  setEditingMessageIndex(index: number | null): void;
  setProgressStatus(message: string | null): void;
  renderMessages(): void;
  onCompacted?(sessionId: string, compactedCount: number, automatic: boolean): void;
  t: Translate;
}

/**
 * Turns composer input into a run request for the plugin-owned session
 * manager. It binds the whole submission to the session that started it, so an
 * intervening chat switch cannot redirect the question, and never owns the run.
 */
export class ResearchQuestionController {
  private readonly options: ResearchQuestionControllerOptions;
  private readonly historyCompactor: ChatHistoryCompactor;
  private readonly waitingSessions = new Set<string>();

  constructor(options: ResearchQuestionControllerOptions) {
    this.options = options;
    this.historyCompactor = new ChatHistoryCompactor(options);
  }

  isRunning(): boolean {
    return this.options.isRunning();
  }

  private hasPendingFiles(sessionId: string): boolean {
    return (
      this.waitingSessions.has(sessionId) ||
      this.options.settleContextPaths?.(sessionId) !== undefined
    );
  }

  /** Waits for the files of the request; false when another submit of the session already waits. */
  private async awaitFiles(sessionId: string): Promise<boolean> {
    if (this.waitingSessions.has(sessionId)) return false;
    this.waitingSessions.add(sessionId);
    this.setProgressStatus(sessionId, this.options.t("chat.attachments.copying"));
    try {
      let pending = this.options.settleContextPaths?.(sessionId);
      while (pending) {
        await pending;
        pending = this.options.settleContextPaths?.(sessionId);
      }
    } finally {
      this.waitingSessions.delete(sessionId);
      this.setProgressStatus(sessionId, null);
    }
    return true;
  }

  async submitQuestion(activeFilePath?: string | null): Promise<void> {
    const capturedActiveFilePath =
      activeFilePath === undefined
        ? this.options.getActiveFilePath()
        : (activeFilePath ?? undefined);
    const capturedIncludeActiveFile = this.options.shouldIncludeActiveFileContext();
    const sessionId = this.options.getSessionId();
    const question = this.options.getQuestionInput().trim();
    const model = this.options.getModelInputValue();

    if (!question || this.isRunning()) {
      return;
    }

    if (question === "/compact") {
      this.options.clearQuestionInput();
      await this.historyCompactor.compactHistory(sessionId, { automatic: false });
      return;
    }

    if (this.options.getSearchUnavailableMessage() !== null) {
      return;
    }

    if (this.hasPendingFiles(sessionId) && !(await this.awaitFiles(sessionId))) return;

    await this.runCapturedQuestion(
      sessionId,
      question,
      model,
      capturedActiveFilePath,
      capturedIncludeActiveFile,
    );
  }

  /**
   * Runs one captured question, retrying after a compaction. The captured
   * session, question, and model are reused so a chat switch during a slow
   * compaction cannot submit the newly selected chat's draft instead.
   */
  private async runCapturedQuestion(
    sessionId: string,
    question: string,
    model: string,
    activeFilePath: string | undefined,
    includeActiveFile: boolean,
    turn: ThinkingTurnOptions = {},
  ): Promise<ClarificationReplyOutcome> {
    const refusal = this.refuseAutomaticRegeneration(sessionId, question, turn);
    if (refusal) return { started: false, reason: refusal };

    const chatHistory = this.options.getMessages(sessionId);
    const pictures = this.pendingPictures(sessionId);
    const blind = this.refuseImages(
      sessionId,
      pictures,
      model,
      { ...turn, question },
      !turn.clarificationReply,
    );
    if (blind) return { started: false, reason: blind };
    if (await this.historyCompactor.compactIfNeeded(sessionId, question)) {
      return this.runCapturedQuestion(
        sessionId,
        question,
        model,
        activeFilePath,
        includeActiveFile,
        turn,
      );
    }

    if (
      this.rejectIfContextWindowExceeded(
        sessionId,
        question,
        chatHistory,
        this.pendingPictures(sessionId).length,
        !turn.clarificationReply,
      )
    ) {
      return { started: false, reason: this.options.t("chat.research.contextTooLong") };
    }

    return this.runQuestion(sessionId, question, model, {
      appendQuestion: true,
      chatHistory,
      activeFilePath,
      includeActiveFile,
      ...turn,
    });
  }

  async submitEditedQuestion(index: number, value: string): Promise<void> {
    const capturedActiveFilePath = this.options.getActiveFilePath();
    const capturedIncludeActiveFile = this.options.shouldIncludeActiveFileContext();
    const sessionId = this.options.getSessionId();
    const question = value.trim();
    const model = this.options.getModelInputValue();

    if (!question || this.isRunning() || this.options.getSearchUnavailableMessage() !== null) {
      return;
    }

    if (this.refuseAutomaticRegeneration(sessionId, question)) return;

    if (this.hasPendingFiles(sessionId) && !(await this.awaitFiles(sessionId))) return;

    const messages = this.options.getMessages(sessionId);
    const hasAnswer = messages[index + 1]?.role === "assistant";
    const chatHistory = hasAnswer ? messages : messages.slice(0, Math.max(0, index));
    const attachments = messages[index]?.attachments ?? [];
    if (this.refuseImages(sessionId, attachments, model, { question })) return;

    if (await this.historyCompactor.compactIfNeeded(sessionId, question)) {
      return;
    }

    if (this.rejectIfContextWindowExceeded(sessionId, question, chatHistory, attachments.length)) {
      return;
    }

    this.options.setEditingMessageIndex(null);

    if (hasAnswer) {
      await this.runQuestion(sessionId, question, model, {
        appendQuestion: true,
        chatHistory,
        activeFilePath: capturedActiveFilePath,
        includeActiveFile: capturedIncludeActiveFile,
        attachments,
      });
      return;
    }

    const sent = [...this.options.getAttachedPaths(sessionId)];
    const pendingContextPaths = this.options.getContextPaths(sessionId);
    const contextPaths =
      pendingContextPaths.length > 0 ? pendingContextPaths : (messages[index]?.contextPaths ?? []);
    this.options.setMessages(
      sessionId,
      messages.map((message, messageIndex) =>
        messageIndex === index
          ? {
              ...message,
              content: question,
              ...(contextPaths.length > 0 ? { contextPaths } : {}),
            }
          : message,
      ),
    );
    this.clearContextPaths(sessionId, sent);
    await this.options.saveCurrentChat(sessionId);
    await this.runQuestion(sessionId, question, model, {
      appendQuestion: false,
      chatHistory,
      contextPaths,
      activeFilePath: capturedActiveFilePath,
      includeActiveFile: capturedIncludeActiveFile,
      attachments,
    });
  }

  /** Starts a Deep Research turn from a card action; the label becomes the user message. */
  async submitResearchTurn(research: ResearchTurnInput, label: string): Promise<void> {
    const sessionId = this.options.getSessionId();
    if (this.isRunning()) return;
    checkPlanReplacementAdmission(research, label, this.options.getResearchState(sessionId));
    const model = this.options.getModelInputValue();
    if (this.hasPendingFiles(sessionId) && !(await this.awaitFiles(sessionId))) return;
    await this.runQuestion(sessionId, label, model, {
      appendQuestion: true,
      chatHistory: this.options.getMessages(sessionId),
      activeFilePath: undefined,
      includeActiveFile: false,
      research,
    });
  }

  /**
   * Sends a reply to clarifying questions as an ordinary user message of a Thinking turn through the
   * same compaction and context-window checks as a typed question. Reports a refusal with its reason to the card instead of a notice.
   */
  async submitClarificationReply(
    text: string,
    reply: ClarificationReply,
  ): Promise<ClarificationReplyOutcome> {
    const sessionId = this.options.getSessionId();
    if (this.isRunning()) return { started: false, reason: null };
    const unavailable = this.options.getSearchUnavailableMessage();
    if (unavailable !== null) return { started: false, reason: unavailable };
    const model = this.options.getModelInputValue();
    if (this.hasPendingFiles(sessionId) && !(await this.awaitFiles(sessionId))) {
      return { started: false, reason: null };
    }
    return this.runCapturedQuestion(sessionId, text, model, undefined, false, {
      thinking: true,
      clarificationReply: reply,
    });
  }

  stopRunningQuestion(): void {
    this.options.stopRun();
  }

  private async runQuestion(
    sessionId: string,
    question: string,
    model: string,
    options: {
      appendQuestion: boolean;
      chatHistory: ChatDisplayMessage[];
      contextPaths?: string[];
      attachments?: ChatAttachment[];
      activeFilePath: string | undefined;
      includeActiveFile: boolean;
      research?: ResearchTurnInput;
      thinking?: true;
      clarificationReply?: ClarificationReply;
    },
  ): Promise<ClarificationReplyOutcome> {
    const sent = options.contextPaths ? [] : [...this.options.getAttachedPaths(sessionId)];
    const contextPaths = options.contextPaths ?? this.options.getContextPaths(sessionId);
    const taken = options.attachments || options.research ? [] : this.pendingPictures(sessionId);
    const attachments = options.attachments ?? taken;
    const blind = this.refuseImages(
      sessionId,
      attachments,
      model,
      { ...options, question },
      !options.clarificationReply,
    );
    if (blind) return { started: false, reason: blind };
    const release = taken.length > 0 ? this.options.holdAttachments?.(sessionId, taken) : undefined;
    let result: ChatRunStartResult;
    try {
      await this.options.updateChatModel(
        sessionId,
        model || this.options.getCurrentModel(sessionId),
      );
      this.setProgressStatus(sessionId, null);

      result = await this.options.startRun(sessionId, {
        question,
        chatHistory: options.chatHistory,
        appendQuestion: options.appendQuestion,
        contextPaths,
        ...(attachments.length > 0 ? { attachments } : {}),
        activeFilePath: options.activeFilePath,
        includeActiveFile: options.includeActiveFile,
        includeContextDiagnostics: this.options.shouldIncludeContextDiagnostics(),
        modelLabel: this.options.getCurrentModelLabel(sessionId),
        ...(options.research ? { research: options.research } : {}),
        ...(options.thinking ? { thinking: true as const } : {}),
        ...(options.clarificationReply ? { clarificationReply: options.clarificationReply } : {}),
      });
    } finally {
      release?.();
    }

    if (!result.started) {
      if (result.error === undefined) return { started: false, reason: null };
      const message = this.options.t(
        result.error instanceof AttachmentMoveError
          ? "chat.attachments.moveFailed"
          : "chat.session.startFailed",
      );
      this.setProgressStatus(sessionId, message);
      if (!options.clarificationReply) new Notice(message);
      return { started: false, reason: message };
    }

    if (this.options.isSessionDisplayed(sessionId)) {
      this.options.clearQuestionInput();
    }
    this.clearContextPaths(sessionId, sent);
    if (taken.length > 0) this.options.clearAttachments?.(sessionId, taken);
    return { started: true };
  }

  private pendingPictures(sessionId: string): ChatAttachment[] {
    return [...(this.options.getAttachments?.(sessionId) ?? [])];
  }

  /** Reports why a question with pictures cannot go to the chosen model; null when it can. */
  private refuseImages(
    sessionId: string,
    attachments: readonly ChatAttachment[],
    model: string,
    turn: ThinkingTurnOptions & { question: string },
    notify = true,
  ): string | null {
    if (attachments.length === 0) return null;
    const { mode } = resolveRunInput(
      { question: turn.question, thinking: turn.thinking },
      this.options.getResearchMode(sessionId),
    );
    const refusal =
      attachments.length > MAX_ATTACHMENTS_PER_MESSAGE
        ? this.options.t("chat.attachments.tooMany", { count: MAX_ATTACHMENTS_PER_MESSAGE })
        : (this.options.getImageRefusal?.(model || this.options.getCurrentModel(sessionId), mode) ??
          null);
    if (refusal === null) return null;
    this.setProgressStatus(sessionId, refusal);
    if (notify && this.options.isSessionDisplayed(sessionId)) new Notice(refusal);
    return refusal;
  }

  private refuseAutomaticRegeneration(
    sessionId: string,
    question: string,
    turn: ThinkingTurnOptions = {},
  ): string | null {
    const { mode } = resolveRunInput(
      { question, thinking: turn.thinking },
      this.options.getResearchMode(sessionId),
    );
    if (mode !== "deep-research") return null;
    const view = this.options.getResearchState(sessionId);
    const active = view.status === "ready" ? view.active : null;
    if (active?.pending?.kind !== "plan" || !active.plan) return null;
    const reason =
      planInstructionLengthRefusal(question)?.message ??
      planReplacementBudgetRefusal(active.budget, active.plan.preset);
    if (reason) {
      this.setProgressStatus(sessionId, reason);
      if (this.options.isSessionDisplayed(sessionId)) new Notice(reason);
    }
    return reason;
  }

  private rejectIfContextWindowExceeded(
    sessionId: string,
    question: string,
    chatHistory: ChatDisplayMessage[],
    pictures = 0,
    notify = true,
  ): boolean {
    const limit = this.options.getContextLimitTokens(sessionId);

    if (!limit) {
      return false;
    }

    const estimatedTokens =
      estimateResearchRequestTokens({
        question,
        chatHistory: chatHistoryForPrompt(chatHistory),
        evidence: [],
        maxEvidenceItems: 0,
        reservedOutputTokens: this.options.getReservedOutputTokens(sessionId),
      }) +
      pictures * IMAGE_TOKEN_ESTIMATE;

    if (estimatedTokens <= limit) {
      return false;
    }

    const message = this.options.t("chat.research.contextTooLong");
    this.setProgressStatus(sessionId, message);
    if (notify) new Notice(message);
    return true;
  }

  private clearContextPaths(sessionId: string, sent: readonly string[]): void {
    this.options.clearContextPaths(sessionId, sent);
  }

  private setProgressStatus(sessionId: string, message: string | null): void {
    if (!this.options.isSessionDisplayed(sessionId)) return;
    this.options.setProgressStatus(message);
  }
}
