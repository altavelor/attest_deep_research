import { ChatStorageError, type ChatRepository } from "@application/ports/chat";
import {
  researchSectionView,
  type SaveChatInput,
  type SavedChat,
  type SavedChatSettings,
  type SavedChatSummary,
} from "@core/chat/savedChat";
import {
  chatHistoryActivity,
  isNonTerminalChatSessionStatus,
  MAX_CONCURRENT_CHAT_SESSIONS,
  nextRunStatus,
  type ChatHistoryActivity,
  type ChatSessionStatus,
  type SavedChatRunState,
} from "@core/chat/chatSession";
import {
  interruptLastAssistantProgress,
  nextAssistantMessage,
  nextUserMessage,
  answerMessageId,
  startAssistantProgress,
} from "@core/conversation";
import { normalizeSubAgentTimeline } from "@core/chat/subAgentTimeline";
import { toUserMessage } from "@core/errors";
import type { SubAgentInspectionPort } from "@application/ports/subAgent";
import { checkPlanReplacementAdmission } from "@application/use-cases/research/deep-research";
import { forkChatSession, type ForkResult, type ForkSource } from "./forkChatSession";
import { chatSaveInput, sessionContentMatchesSavedChat } from "./chatSaveInput";
import {
  adoptSessionFiles,
  AttachmentMoveError,
  deleteOwnerFiles,
  readSessionImage,
  requiresStoredFiles,
} from "./chatImageLifecycle";
import { deleteAllChats, type DeleteAllChatsResult } from "./deleteAllChats";
import { ensureBaseline, recordCompaction, recordSettingsChange } from "./chatJournal";
import { ChatSessionRuntime, type ChatSessionRuntimeHost } from "./ChatSessionRuntime";
import type { ResearchPlanEditRequest } from "./ChatResearchState";
import { deepResearchRejected } from "@core/research/deepResearch";
import { normalizeStaleChats } from "./staleChatRecovery";
import { terminalBudget } from "./terminalSave";
import {
  rewriteSession,
  type RewriteOutcome,
  type SessionAfter,
  type SessionRewrite,
} from "./chatSessionRewrite";
import {
  previewRollback,
  rollbackLastTurnOf,
  type RollbackContext,
  type RollbackOutcome,
} from "./rollbackLastTurn";
import {
  createIdleSessionState,
  resolveRunInput,
  sessionStateFromSavedChat,
} from "./chatSessionSnapshots";
import type {
  ChatRunRequest,
  ChatSessionChangeKind,
  ChatSessionEnvironment,
  ChatSessionListener,
  ChatSessionState,
  ChatSessionViewProbe,
} from "./chatSessionTypes";

export interface DeleteChatOutcome {
  pagesKept: boolean;
}

const RUN_ACTIVE = "The plan cannot be edited while this chat is running.";

export interface ChatSessionManagerOptions {
  repository: ChatRepository;
  environment: ChatSessionEnvironment;
  persistDiagnostics(): boolean;
}

export type ChatRowStatusInput = Pick<SavedChatSummary, "id" | "unreadCompletion"> & {
  lastRun?: SavedChatRunState;
};

export type ResearchPlanEditResult = { ok: true } | { ok: false; message: string };

export interface ChatRunStartResult {
  started: boolean;
  error?: unknown;
}

/**
 * Plugin-owned registry of chat sessions. It persists run boundaries, enforces
 * the FIFO concurrency policy, routes stream events by session and run, and
 * survives every chat view being closed.
 */
export class ChatSessionManager {
  private readonly sessions = new Map<string, ChatSessionRuntime>();
  private readonly pending = new Map<string, { request: ChatRunRequest; runId: string }>();
  private readonly executions = new Map<string, Promise<void>>();
  private readonly listeners = new Set<ChatSessionListener>();
  private readonly slots = new Map<string, string>();
  private readonly forking = new Set<string>();
  private readonly starting = new Set<string>();
  private readonly startRequests = new Map<string, Promise<ChatRunStartResult>>();
  private readonly saveRequests = new Map<string, Promise<void>>();
  private readonly deleting = new Set<string>();
  private readonly orphanedPages = new Map<string, boolean>();
  private readonly reservedChatIds = new Map<string, string>();
  private readonly editingPlans = new Set<string>();
  private readonly finishing = new Set<string>();
  private readonly rewriting = new Set<string>();
  private readonly rollbackWrites = new Map<string, Promise<boolean>>();
  private readonly rollbackSaves = new Map<string, Promise<void>>();
  private readonly cleaningRollback = new Set<string>();
  private queue: string[] = [];
  private readonly views = new Set<ChatSessionViewProbe>();
  private lastDisplayedSessionId: string | null = null;
  private sequence = 0;
  private disposed = false;

  constructor(private readonly options: ChatSessionManagerOptions) {}

  subscribe(listener: ChatSessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Registers a view and returns its detach function. The probe reports which
   * session that view is displaying, so selection stays owned by each view.
   */
  attachView(probe: ChatSessionViewProbe): () => void {
    this.views.add(probe);
    return () => {
      this.views.delete(probe);
    };
  }

  /** Records what a view is showing so a reopened tab resumes the same chat. */
  noteDisplayed(sessionId: string): void {
    this.lastDisplayedSessionId = sessionId;
  }

  get resumableSessionId(): string | null {
    const sessionId = this.lastDisplayedSessionId;
    return sessionId !== null && this.sessions.has(sessionId) ? sessionId : null;
  }

  listSessions(): ChatSessionState[] {
    return [...this.sessions.values()].map((runtime) => runtime.state);
  }

  getSession(sessionId: string): ChatSessionState | undefined {
    return this.sessions.get(sessionId)?.state;
  }

  getSessionByChatId(chatId: string): ChatSessionState | undefined {
    return this.listSessions().find((state) => state.chatId === chatId);
  }

  createSession(chatSettings: SavedChatSettings): ChatSessionState {
    this.sequence += 1;
    const sessionId = `session-${this.sequence}`;
    const state = createIdleSessionState(sessionId, chatSettings);
    this.sessions.set(sessionId, new ChatSessionRuntime(state, this.runtimeHost()));
    return state;
  }

  /** Returns the live session of a saved chat, creating one from disk if needed. */
  adoptChat(chat: SavedChat, chatSettings: SavedChatSettings): ChatSessionState {
    const existing = this.getSessionByChatId(chat.id);
    if (existing) return existing;
    this.sequence += 1;
    const sessionId = `session-${this.sequence}`;
    const state = sessionStateFromSavedChat(sessionId, chat, chatSettings);
    this.sessions.set(sessionId, new ChatSessionRuntime(state, this.runtimeHost()));
    return state;
  }

  /**
   * Drops an idle, never-persisted session so abandoned drafts do not pile up.
   * A session whose run-start save is still in flight is kept: it is about to
   * own a persisted chat and a live run.
   */
  discardSession(sessionId: string): void {
    const state = this.getSession(sessionId);
    if (!state || state.chatId !== null || isNonTerminalChatSessionStatus(state.status)) return;
    if (this.starting.has(sessionId)) return;
    const runtime = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    void runtime?.dispose().catch((error: unknown) => this.options.environment.logError?.(error));
    void this.deleteUnsavedFiles(sessionId);
  }

  /** Deletes what a session that never became a chat stored, also under the id kept for it. */
  private async deleteUnsavedFiles(sessionId: string): Promise<void> {
    const reserved = this.reservedChatIds.get(sessionId);
    this.reservedChatIds.delete(sessionId);
    if (reserved) {
      await deleteOwnerFiles(this.options.environment, { kind: "chat", id: reserved });
    }
    await deleteOwnerFiles(this.options.environment, { kind: "pending", sessionId });
  }

  /** Reads a picture the chat of a session stored, or undefined when it is gone or unreadable. */
  readChatImage(sessionId: string, id: string) {
    return readSessionImage(this.options.environment, this.sessions.get(sessionId)?.state, id);
  }

  update(
    sessionId: string,
    patch: Partial<
      Pick<
        ChatSessionState,
        | "messages"
        | "lastAnswer"
        | "sourceRegistry"
        | "attachedContextPaths"
        | "chatSettings"
        | "draft"
      >
    >,
  ): void {
    const state = this.getSession(sessionId);
    if (!state) return;
    if (
      (this.rollbackWrites.has(sessionId) || this.cleaningRollback.has(sessionId)) &&
      (patch.messages !== undefined ||
        patch.lastAnswer !== undefined ||
        patch.sourceRegistry !== undefined)
    ) {
      this.emitError(
        sessionId,
        new Error("Wait for rollback to finish before editing the conversation."),
      );
      const {
        messages: _messages,
        lastAnswer: _answer,
        sourceRegistry: _registry,
        ...composer
      } = patch;
      patch = composer;
    }
    const previous = state.chatSettings;
    Object.assign(state, patch);
    if (patch.chatSettings && this.options.persistDiagnostics()) {
      recordSettingsChange(state, previous, this.options.environment.now());
    }
  }

  /** Journals a history compaction of a live session while diagnostics are kept. */
  recordCompaction(sessionId: string, compactedCount: number, automatic: boolean): void {
    const state = this.getSession(sessionId);
    if (
      !state ||
      !this.options.persistDiagnostics() ||
      this.rollbackWrites.has(sessionId) ||
      this.cleaningRollback.has(sessionId)
    )
      return;
    recordCompaction(state, compactedCount, automatic, this.options.environment.now());
  }

  /**
   * Persists everything except run lifecycle. It stands down while the same
   * chat is starting a run or being deleted, so an ordinary save can neither
   * roll back a run-start snapshot nor recreate a deleted chat.
   */
  async save(sessionId: string): Promise<void> {
    if (this.disposed) return;
    const rollback = this.rollbackWrites.get(sessionId);
    if (rollback) {
      const pending = this.rollbackSaves.get(sessionId);
      if (pending) return pending;
      const save = rollback.then((ready) => {
        if (!ready) {
          throw new ChatStorageError("chat-missing", "The chat closed before it could be saved.");
        }
        return this.saveNow(sessionId);
      });
      this.rollbackSaves.set(sessionId, save);
      try {
        await save;
      } finally {
        this.rollbackSaves.delete(sessionId);
      }
      return;
    }
    await this.saveNow(sessionId);
  }

  private async saveNow(sessionId: string): Promise<void> {
    const saveRequest = this.persistSession(sessionId);
    this.saveRequests.set(sessionId, saveRequest);
    try {
      await saveRequest;
    } finally {
      if (this.saveRequests.get(sessionId) === saveRequest) {
        this.saveRequests.delete(sessionId);
      }
    }
  }

  rewriteSession(
    sessionId: string,
    rewrite: SessionRewrite,
    after?: SessionAfter,
  ): Promise<RewriteOutcome> {
    return this.runSessionRewrite(sessionId, rewrite, after, "persist-live");
  }

  async forkChat(source: ForkSource, title: string): Promise<ForkResult> {
    const sourceId =
      "chatId" in source ? source.chatId : (this.getSession(source.sessionId)?.chatId ?? null);
    if (this.isForking(sourceId) || (sourceId !== null && this.deleting.has(sourceId))) {
      return { ok: false, refusal: "run-active" };
    }
    const key = sourceId?.toLowerCase();
    if (key !== undefined) this.forking.add(key);
    const { repository, environment } = this.options;
    try {
      return await forkChatSession(
        {
          repository,
          webPages: environment.webPages,
          chatFiles: environment.chatFiles,
          now: () => environment.now(),
          sessionIdOf: (id) => this.getSessionByChatId(id)?.sessionId,
          sessionState: (id) => this.getSession(id),
          isBusy: (id) => this.sessionBusy(id, false),
          saveInput: (state) => this.saveInput(state),
          settle: (id) => this.awaitPendingWrites(id),
          deleteWebPages: (id) => this.deleteWebPages(id, false),
          logError: (error) => environment.logError?.(error),
        },
        source,
        title,
      );
    } finally {
      if (key !== undefined) this.forking.delete(key);
    }
  }

  private isForking(chatId: string | null): boolean {
    return chatId !== null && this.forking.has(chatId.toLowerCase());
  }

  previewRollback(sessionId: string): Promise<RollbackOutcome> {
    return previewRollback(this.rollbackContext(), sessionId);
  }

  rollbackLastTurn(sessionId: string): Promise<RollbackOutcome> {
    return rollbackLastTurnOf(this.rollbackContext(), sessionId);
  }

  private rollbackContext(): RollbackContext {
    return {
      repository: this.options.repository,
      webPages: this.options.environment.webPages,
      sessionState: (id) => this.getSession(id),
      isBusy: (id) => this.sessionBusy(id),
      rewrite: (id, rewrite, after) => this.runSessionRewrite(id, rewrite, after, "stored-only"),
      setDraft: (id, draft) => this.update(id, { draft }),
      logError: (error) => this.options.environment.logError?.(error),
    };
  }

  private runSessionRewrite(
    sessionId: string,
    rewrite: SessionRewrite,
    after: SessionAfter | undefined,
    preparation: "persist-live" | "stored-only",
  ): Promise<RewriteOutcome> {
    let releaseWrites: ((ready: boolean) => void) | undefined;
    return rewriteSession(
      {
        repository: this.options.repository,
        getRuntime: (id) => this.sessions.get(id),
        replaceRuntime: (id, runtime) => {
          this.sessions.set(id, runtime);
          if (this.rollbackWrites.delete(id)) {
            this.cleaningRollback.add(id);
            releaseWrites?.(true);
          }
        },
        isBusy: (id) => this.sessionBusy(id),
        isDisposed: () => this.disposed,
        ...(preparation === "persist-live"
          ? {
              persist: async (id: string) => {
                const runtime = this.sessions.get(id);
                if (runtime) await runtime.persist(this.saveInput(runtime.state));
              },
            }
          : {
              matchesStored: (state: ChatSessionState, chat: SavedChat) =>
                sessionContentMatchesSavedChat(state, chat, this.options.persistDiagnostics()),
              needsRuntime: (id: string) => this.rollbackSaves.has(id),
            }),
        settle: (chatId) => this.awaitPendingWrites(chatId),
        createRuntime: (state, source) => new ChatSessionRuntime(state, this.runtimeHost(), source),
        begin: (id) => {
          this.rewriting.add(id);
          if (preparation === "stored-only") {
            this.rollbackWrites.set(
              id,
              new Promise((resolve) => {
                releaseWrites = resolve;
              }),
            );
          }
        },
        end: (id) => {
          this.rewriting.delete(id);
          this.rollbackWrites.delete(id);
          this.cleaningRollback.delete(id);
          releaseWrites?.(!this.disposed);
        },
        emit: (id, kind) => this.emit(id, kind),
        logError: (error) => this.options.environment.logError?.(error),
      },
      sessionId,
      rewrite,
      after,
    );
  }

  private sessionBusy(sessionId: string, includeForks = true): boolean {
    const state = this.getSession(sessionId);
    return (
      this.starting.has(sessionId) ||
      this.editingPlans.has(sessionId) ||
      this.rewriting.has(sessionId) ||
      this.finishing.has(sessionId) ||
      this.executions.has(sessionId) ||
      this.slots.has(sessionId) ||
      (state !== undefined &&
        ((includeForks && this.isForking(state.chatId)) ||
          isNonTerminalChatSessionStatus(state.status) ||
          (state.chatId !== null && this.deleting.has(state.chatId))))
    );
  }

  private async persistSession(sessionId: string): Promise<void> {
    if (this.rewriting.has(sessionId) && !this.cleaningRollback.has(sessionId)) return;
    const runtime = this.sessions.get(sessionId);
    const state = runtime?.state;
    if (!runtime || !state || (state.chatId === null && state.messages.length === 0)) return;
    if (isNonTerminalChatSessionStatus(state.status) || this.starting.has(sessionId)) return;
    if (state.chatId !== null && this.deleting.has(state.chatId)) return;
    await runtime.persist(this.saveInput(state));
  }

  /**
   * Commits a manual edit of a chat's pending research plan without a chat turn. It is refused
   * while a run of the chat is active or starting, and no run can start until the edit is saved.
   */
  async editResearchPlan(
    sessionId: string,
    request: ResearchPlanEditRequest,
  ): Promise<ResearchPlanEditResult> {
    const runtime = this.sessions.get(sessionId);
    const state = runtime?.state;
    const refusal = !runtime || !state ? RUN_ACTIVE : this.planEditRefusal(sessionId, state);
    if (refusal || !runtime) {
      return {
        ok: false,
        message: deepResearchRejected("research-run-active", refusal ?? RUN_ACTIVE).message,
      };
    }
    this.editingPlans.add(sessionId);
    try {
      await runtime.editResearchPlan(request);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.editingPlans.delete(sessionId);
    }
    this.emit(sessionId, "messages");
    return { ok: true };
  }

  private planEditRefusal(sessionId: string, state: ChatSessionState): string | null {
    if (this.isForking(state.chatId)) {
      return "The plan cannot be edited while a chat fork is being saved.";
    }
    if (this.editingPlans.has(sessionId)) return "The plan is already being saved.";
    if (this.rewriting.has(sessionId)) {
      return "The plan cannot be edited while this chat is being rewritten.";
    }
    if (state.chatId !== null && this.deleting.has(state.chatId)) {
      return "The plan cannot be edited while this chat is being deleted.";
    }
    if (isNonTerminalChatSessionStatus(state.status) || this.starting.has(sessionId)) {
      return RUN_ACTIVE;
    }
    return null;
  }

  /** Returns the read and user-stop port of one chat's child sessions, or null. */
  getSubAgentInspection(sessionId: string): SubAgentInspectionPort | null {
    return this.sessions.get(sessionId)?.subAgentInspection() ?? null;
  }

  /** Records a presentation update against the run's diagnostics collector. */
  recordRender(sessionId: string, kind: "markdown" | "coalesced"): void {
    this.sessions.get(sessionId)?.recordRender(kind);
  }

  status(chatId: string): ChatSessionStatus {
    return this.getSessionByChatId(chatId)?.status ?? "idle";
  }

  /**
   * Status a chat-list row should display: the live session when there is one,
   * the persisted last run otherwise. A completed or interrupted run announces
   * itself only until that chat is opened; a failure keeps its marker, so a
   * broken run stays findable in the list afterwards.
   */
  rowStatus(chat: ChatRowStatusInput): ChatSessionStatus {
    const session = this.getSessionByChatId(chat.id);
    const status = session?.status ?? persistedStatus(chat.lastRun);
    if (status !== "completed" && status !== "interrupted") return status;
    return (session ? session.unreadCompletion : chat.unreadCompletion) ? status : "idle";
  }

  /** Merges live session statuses over persisted summaries for the toolbar badges. */
  activity(summaries: readonly SavedChatSummary[]): ChatHistoryActivity {
    const entries = summaries.map((summary) => {
      const session = this.getSessionByChatId(summary.id);
      return {
        status: session?.status ?? persistedStatus(summary.lastRun),
        unreadCompletion: session ? session.unreadCompletion : summary.unreadCompletion,
      };
    });
    for (const state of this.listSessions()) {
      if (state.chatId && summaries.some((summary) => summary.id === state.chatId)) continue;
      entries.push({ status: state.status, unreadCompletion: state.unreadCompletion });
    }
    return chatHistoryActivity(entries);
  }

  canDeleteChat(chatId: string): boolean {
    if (this.deleting.has(chatId) || this.isForking(chatId)) return false;
    const session = this.getSessionByChatId(chatId);
    if (
      session &&
      (this.starting.has(session.sessionId) || this.rewriting.has(session.sessionId))
    ) {
      return false;
    }
    return !isNonTerminalChatSessionStatus(this.status(chatId));
  }

  /**
   * Deletes a chat, never concurrently with a run start on the same chat. It
   * waits for a start already in flight, refuses once that run owns the chat,
   * and blocks a start from resurrecting the file while the deletion runs.
   */
  async deleteChat(chatId: string): Promise<DeleteChatOutcome> {
    await this.awaitPendingWrites(chatId);
    if (!this.canDeleteChat(chatId)) {
      throw new Error(`Chat ${chatId} is running and cannot be deleted.`);
    }

    this.deleting.add(chatId);
    const session = this.getSessionByChatId(chatId);
    const runtime = session ? this.sessions.get(session.sessionId) : undefined;
    let pagesKept: boolean;
    try {
      await runtime?.discardWrites();
      await this.options.repository.deleteChat(chatId);
      pagesKept = !(await this.deleteWebPages(chatId));
    } catch (error) {
      runtime?.reopenWrites();
      throw error;
    } finally {
      this.deleting.delete(chatId);
    }
    if (session) this.sessions.delete(session.sessionId);
    await runtime?.dispose().catch((error: unknown) => this.options.environment.logError?.(error));
    return { pagesKept };
  }

  private async deleteWebPages(chatId: string, deleteFiles = true): Promise<boolean> {
    const filesGone =
      !deleteFiles ||
      (await deleteOwnerFiles(this.options.environment, { kind: "chat", id: chatId }));
    try {
      await this.options.environment.webPages?.delete(chatId);
      if (filesGone) this.orphanedPages.delete(chatId);
      else this.orphanedPages.set(chatId, true);
      return true;
    } catch (error) {
      this.orphanedPages.set(chatId, !filesGone || this.orphanedPages.get(chatId) === true);
      this.options.environment.logError?.(error);
      return false;
    }
  }

  /**
   * Deletes every saved chat that is not running; see deleteAllChats for the result. It first
   * retries the saved web pages of chats deleted earlier whose pages could not be removed.
   */
  deleteAllChats(): Promise<DeleteAllChatsResult> {
    const orphanedPages = new Map(this.orphanedPages);
    return deleteAllChats({
      repository: this.options.repository,
      orphanedPages: [...orphanedPages.keys()],
      deleteWebPages: (chatId) => this.deleteWebPages(chatId, orphanedPages.get(chatId) === true),
      canDeleteChat: (chatId) => this.canDeleteChat(chatId),
      deleteChat: (chatId) => this.deleteChat(chatId),
      logError: (error) => this.options.environment.logError?.(error),
    });
  }

  private async awaitPendingWrites(chatId: string): Promise<void> {
    const session = this.getSessionByChatId(chatId);
    if (!session) return;
    await Promise.allSettled([
      this.startRequests.get(session.sessionId),
      this.saveRequests.get(session.sessionId),
    ]);
  }

  /** Clears the unread-completion marker of a chat the user is now looking at. */
  async markViewed(sessionId: string): Promise<void> {
    const state = this.getSession(sessionId);
    if (!state || !state.unreadCompletion) return;
    state.unreadCompletion = false;
    this.emit(sessionId, "status");
    if (state.chatId) {
      await this.options.repository.setChatUnreadCompletion(state.chatId, false);
    }
  }

  /** Reports an in-flight run start before the session status reflects it. */
  isRunStarting(sessionId: string): boolean {
    return this.starting.has(sessionId);
  }

  /**
   * Persists the run-start snapshot, then either queues the session or starts
   * consuming its stream. The model is never contacted before the repository
   * returns a durable chat id.
   */
  async start(sessionId: string, request: ChatRunRequest): Promise<ChatRunStartResult> {
    const startRequest = this.beginRun(sessionId, request);
    this.startRequests.set(sessionId, startRequest);
    try {
      return await startRequest;
    } finally {
      if (this.startRequests.get(sessionId) === startRequest) {
        this.startRequests.delete(sessionId);
      }
    }
  }

  private async beginRun(sessionId: string, request: ChatRunRequest): Promise<ChatRunStartResult> {
    const runtime = this.sessions.get(sessionId);
    if (this.disposed || !runtime) return { started: false };
    const state = runtime.state;
    if (
      isNonTerminalChatSessionStatus(state.status) ||
      this.starting.has(sessionId) ||
      this.editingPlans.has(sessionId) ||
      this.rewriting.has(sessionId)
    ) {
      return { started: false };
    }
    if (this.isForking(state.chatId)) {
      return { started: false, error: new Error("The chat is being forked.") };
    }
    if (state.chatId !== null && this.deleting.has(state.chatId)) {
      return { started: false };
    }

    try {
      checkPlanReplacementAdmission(
        request.research,
        request.question,
        researchSectionView(state.deepResearch),
      );
    } catch (error) {
      return { started: false, error };
    }

    this.starting.add(sessionId);
    const runId = this.options.environment.createRunId();
    const startedAt = this.options.environment.now().toISOString();
    const status = this.queue.length > 0 ? "queued" : nextRunStatus(this.slots.size);
    if (status === "running") this.slots.set(sessionId, runId);
    const withQuestion = request.appendQuestion
      ? nextUserMessage(
          state.messages,
          request.question,
          request.contextPaths,
          request.clarificationReply,
          request.research !== undefined,
          request.attachments,
        )
      : state.messages;
    const timeline = normalizeSubAgentTimeline({
      ...state,
      messages: startAssistantProgress(
        withQuestion,
        resolveRunInput(request, state.chatSettings.researchMode).mode,
        answerMessageId(runId),
      ),
    });
    const journalBeforeRun = state.diagnosticJournal;
    if (this.options.persistDiagnostics()) {
      const question = request.appendQuestion ? withQuestion.at(-1) : undefined;
      const at = question ? new Date(question.createdAt) : this.options.environment.now();
      ensureBaseline(state, state.chatSettings, at);
    }

    const needsFiles = requiresStoredFiles(request.contextPaths, request.attachments);
    try {
      const chatId = needsFiles ? await this.moveRequestFiles(state) : state.chatId;
      if (!needsFiles || !this.disposed) {
        await runtime.persist({
          ...this.saveInput({ ...state, ...timeline }),
          ...(chatId === null ? {} : { id: chatId }),
          unreadCompletion: false,
          lastRun: { runId, startedAt, status },
        });
        if (state.chatId === null)
          throw new Error("The chat was not saved before its run started.");
        this.reservedChatIds.delete(sessionId);
        if (!needsFiles) {
          await adoptSessionFiles(this.options.environment, sessionId, state.chatId);
        }
      }
    } catch (error) {
      state.diagnosticJournal = journalBeforeRun;
      this.starting.delete(sessionId);
      this.releaseSlot(sessionId, runId);
      this.options.environment.logError?.(error);
      this.emit(sessionId, "status");
      return { started: false, error };
    }

    this.starting.delete(sessionId);
    const deleted = state.chatId !== null && this.deleting.has(state.chatId);
    if (this.disposed || !this.sessions.has(sessionId) || deleted) {
      this.releaseSlot(sessionId, runId);
      return { started: false };
    }

    state.messages = timeline.messages;
    state.timelineSequence = Math.max(state.timelineSequence, timeline.timelineSequence);
    state.status = status;
    state.activeRunId = runId;
    state.startedAt = startedAt;
    state.completedAt = null;
    state.lastAnswer = null;
    state.progressLabel = null;
    state.researchActivity = null;
    state.runMetrics = null;
    state.round = null;
    state.unreadCompletion = false;
    state.interruptionReason = null;
    state.draft = "";
    this.pending.set(sessionId, { request, runId });
    this.emit(sessionId, "messages");
    this.emit(sessionId, "status");

    if (status === "queued") {
      this.queue.push(sessionId);
      void this.promoteNext();
      return { started: true };
    }

    this.launch(sessionId);
    return { started: true };
  }

  /**
   * Moves the files a request reads into its chat before anything about the request is saved, and
   * returns the chat's id. A session without a chat moves them under an id kept for it until the
   * chat is saved with that id, so a failed move leaves no chat behind and a retry finds them.
   */
  private async moveRequestFiles(state: ChatSessionState): Promise<string> {
    const { sessionId } = state;
    const chatId = state.chatId ?? this.reservedChatIds.get(sessionId) ?? crypto.randomUUID();
    if (state.chatId === null) this.reservedChatIds.set(sessionId, chatId);
    if (!(await adoptSessionFiles(this.options.environment, sessionId, chatId))) {
      throw new AttachmentMoveError();
    }
    return chatId;
  }

  /** Cancels one session only; repeated calls on the same session are ignored. */
  stop(sessionId: string): void {
    const runtime = this.sessions.get(sessionId);
    if (!runtime) return;
    const state = runtime.state;
    if (state.status !== "queued" && state.status !== "running") return;

    const wasQueued = state.status === "queued";
    state.status = "stopping";
    state.interruptionReason = "user";
    if (state.activeRunId) runtime.fence(state.activeRunId);
    this.emit(sessionId, "status");

    if (wasQueued) {
      this.queue = this.queue.filter((queued) => queued !== sessionId);
      void this.finish(sessionId, { outcome: "interrupted" });
      return;
    }

    runtime.abort();
  }

  /** Startup recovery of runs a crash left non-terminal; see `normalizeStaleChats`. */
  normalizeStaleChats(): Promise<void> {
    return normalizeStaleChats(this.options.repository, this.options.environment.now());
  }

  /**
   * Plugin unload. Synchronously rejects new work, fences and aborts every run,
   * and starts bounded best-effort persistence whose completion is not awaited
   * by Obsidian. The result also waits for a run start still moving stored files.
   */
  dispose(): Promise<void> {
    this.disposed = true;
    this.queue = [];
    const writes: Promise<unknown>[] = [...this.startRequests.values()];
    const now = this.options.environment.now();
    const completedAt = now.toISOString();
    const logError = (error: unknown): void => this.options.environment.logError?.(error);

    for (const [id, runtime] of this.sessions) {
      const state = runtime.state;
      if (!isNonTerminalChatSessionStatus(state.status)) {
        const rollbackSave = this.rollbackSaves.get(id);
        const save = this.saveRequests.get(id);
        if (rollbackSave || save) {
          writes.push(
            Promise.allSettled([rollbackSave, save])
              .then(() => {
                const current = this.sessions.get(id) ?? runtime;
                this.sessions.delete(id);
                return current.dispose();
              })
              .catch(logError),
          );
        } else {
          this.sessions.delete(id);
          writes.push(runtime.dispose().catch(logError));
        }
        continue;
      }
      this.sessions.delete(id);
      const runId = state.activeRunId;
      if (runId) runtime.fence(runId);
      runtime.abort();
      const closing = runId ? runtime.closeSubAgents(runId, "plugin-unload") : Promise.resolve();
      state.status = "interrupted";
      state.interruptionReason = "plugin-unload";
      state.completedAt = completedAt;
      state.messages = interruptLastAssistantProgress(state.messages, now.getTime());
      state.activeRunId = null;
      const lastRun = runId
        ? {
            runId,
            startedAt: state.startedAt ?? completedAt,
            completedAt,
            status: "interrupted" as const,
            interruptionReason: "plugin-unload" as const,
          }
        : null;
      const budget = terminalBudget();
      writes.push(
        budget
          .within(closing)
          .then(() =>
            state.chatId && lastRun
              ? runtime.persist({ ...this.saveInput(state), lastRun })
              : undefined,
          )
          .catch(logError)
          .finally(() => budget.cancel())
          .then(() => runtime.dispose())
          .catch(logError),
      );
    }

    this.slots.clear();
    this.starting.clear();
    this.startRequests.clear();
    this.saveRequests.clear();
    this.deleting.clear();
    this.pending.clear();
    this.reservedChatIds.clear();
    this.executions.clear();
    this.listeners.clear();
    this.views.clear();
    this.lastDisplayedSessionId = null;
    return Promise.allSettled(writes).then(() => undefined);
  }

  private isDisplayed(sessionId: string): boolean {
    for (const probe of this.views) {
      if (probe() === sessionId) return true;
    }
    return false;
  }

  private launch(sessionId: string): void {
    const runtime = this.sessions.get(sessionId);
    const pending = this.pending.get(sessionId);
    if (!runtime || !pending) return;
    this.slots.set(sessionId, pending.runId);
    const execution = runtime
      .execute(pending.request, pending.runId)
      .then((result) => this.finish(sessionId, result))
      .catch((error: unknown) => {
        this.options.environment.logError?.(error);
      });
    this.executions.set(sessionId, execution);
  }

  private async finish(
    sessionId: string,
    result: { outcome: "completed" | "failed" | "interrupted"; error?: unknown },
  ): Promise<void> {
    this.finishing.add(sessionId);
    try {
      const runtime = this.sessions.get(sessionId);
      if (!runtime) return;
      const state = runtime.state;
      const runId = state.activeRunId;
      if (runId) runtime.fence(runId);
      const closing = runId ? runtime.closeSubAgents(runId, result.outcome) : Promise.resolve();
      const now = this.options.environment.now();
      const completedAt = now.toISOString();
      let failure: unknown;

      if (result.outcome === "completed") {
        state.status = "completed";
        state.interruptionReason = null;
        state.unreadCompletion = !this.isDisplayed(sessionId);
      } else if (result.outcome === "failed") {
        state.status = "failed";
        failure = result.error;
        state.messages = nextAssistantMessage(
          interruptLastAssistantProgress(state.messages, now.getTime()),
          toUserMessage(result.error),
        );
      } else {
        state.status = "interrupted";
        state.interruptionReason = state.interruptionReason ?? "user";
        state.messages = interruptLastAssistantProgress(state.messages, now.getTime());
        state.unreadCompletion = !this.isDisplayed(sessionId);
      }

      state.completedAt = completedAt;
      state.activeRunId = null;
      state.progressLabel = null;
      state.researchActivity = null;
      this.pending.delete(sessionId);

      if (!runId) this.publishTerminal(sessionId);
      if (runId) {
        const budget = terminalBudget();
        await budget.within(closing);
        this.publishTerminal(sessionId);
        const saving = runtime.persist({
          ...this.saveInput(state),
          unreadCompletion: state.unreadCompletion,
          lastRun: this.terminalRunState(state, runId, completedAt),
        });
        const outcome = await budget.within(saving);
        budget.cancel();
        if (outcome.status === "failed") {
          this.options.environment.logError?.(outcome.error);
          failure = failure ?? outcome.error;
        } else if (outcome.status === "timeout") {
          saving.catch((error: unknown) => this.options.environment.logError?.(error));
        }
      }

      if (failure !== undefined) this.emitError(sessionId, failure);
      this.releaseSlot(sessionId, runId);
    } finally {
      this.finishing.delete(sessionId);
    }
  }

  private publishTerminal(sessionId: string): void {
    this.emit(sessionId, "messages");
    this.emit(sessionId, "status");
  }

  private terminalRunState(
    state: ChatSessionState,
    runId: string,
    completedAt: string,
  ): SavedChatRunState {
    const base = { runId, startedAt: state.startedAt ?? completedAt, completedAt };
    if (state.status === "interrupted") {
      return {
        ...base,
        status: "interrupted",
        interruptionReason: state.interruptionReason ?? "user",
      };
    }
    return { ...base, status: state.status === "failed" ? "failed" : "completed" };
  }

  /**
   * Releases the slot of one run only. A slot already reserved by a newer run
   * of the same session is left alone, and only a released slot is handed to
   * the queue.
   */
  private releaseSlot(sessionId: string, runId: string | null): void {
    this.executions.delete(sessionId);
    if (runId === null || this.slots.get(sessionId) !== runId) return;
    this.slots.delete(sessionId);
    void this.promoteNext();
  }

  private async promoteNext(): Promise<void> {
    if (this.disposed || this.slots.size >= MAX_CONCURRENT_CHAT_SESSIONS) return;
    const sessionId = this.queue.shift();
    if (!sessionId) return;
    const runtime = this.sessions.get(sessionId);
    const pending = this.pending.get(sessionId);
    if (!runtime || !pending || runtime.state.status !== "queued") {
      void this.promoteNext();
      return;
    }

    runtime.state.status = "running";
    this.slots.set(sessionId, pending.runId);
    this.emit(sessionId, "status");
    if (runtime.state.chatId) {
      try {
        await this.options.repository.setChatRunState(runtime.state.chatId, {
          runId: pending.runId,
          startedAt: runtime.state.startedAt ?? this.options.environment.now().toISOString(),
          status: "running",
        });
      } catch (error) {
        this.options.environment.logError?.(error);
      }
    }
    if (this.disposed) return;
    if (runtime.state.status !== "running") {
      await this.finish(sessionId, { outcome: "interrupted" });
      return;
    }
    this.launch(sessionId);
  }

  private saveInput(state: ChatSessionState): SaveChatInput {
    return chatSaveInput(state, this.options.persistDiagnostics());
  }

  private runtimeHost(): ChatSessionRuntimeHost {
    return {
      environment: this.options.environment,
      repository: this.options.repository,
      emit: (sessionId: string, kind: ChatSessionChangeKind) => this.emit(sessionId, kind),
      saveInput: (state) => this.saveInput(state),
    };
  }

  private emit(sessionId: string, kind: ChatSessionChangeKind): void {
    const chatId = this.getSession(sessionId)?.chatId ?? null;
    for (const listener of [...this.listeners]) {
      try {
        listener({ sessionId, chatId, kind });
      } catch (error) {
        this.options.environment.logError?.(error);
      }
    }
  }

  /** Surfaces a run or persistence failure to whichever views are attached. */
  private emitError(sessionId: string, error: unknown): void {
    const chatId = this.getSession(sessionId)?.chatId ?? null;
    for (const listener of [...this.listeners]) {
      listener({ sessionId, chatId, kind: "error", error });
    }
  }
}

function persistedStatus(lastRun: SavedChatRunState | undefined): ChatSessionStatus {
  if (!lastRun) return "idle";
  return isNonTerminalChatSessionStatus(lastRun.status) ? "interrupted" : lastRun.status;
}
