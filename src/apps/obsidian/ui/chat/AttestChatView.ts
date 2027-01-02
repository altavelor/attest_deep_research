import { ItemView, Notice, WorkspaceLeaf, Platform, setIcon } from "obsidian";

import {
  SavedChat,
  SavedChatSettings,
  SavedChatSummary,
  inferChatTitle,
  researchSectionView,
} from "@core/chat/savedChat";
import type { ResearchMode } from "@core/research";
import { ResearchService } from "@application/use-cases/research";
import {
  finishedResearchReport,
  researchReportMessage,
  type ResearchExportContext,
} from "@application/use-cases/research/deep-research";
import {
  planModeOf,
  type ResearchPlanMode,
  type ResearchPreset,
  type ResearchReport,
  type ResearchTurnInput,
} from "@core/research/deepResearch";
import type {
  ChatRunRequest,
  ChatRunStartResult,
  ChatSessionChange,
  ChatSessionManager,
  ChatSessionState,
} from "@application/use-cases/chat";
import { isNonTerminalChatSessionStatus } from "@core/chat/chatSession";
import type { ChatSessionStatus } from "@core/chat/chatSession";
import type { ResearchSearchMode } from "@application/use-cases/research";
import { ResearchAnswer } from "@core/answer";
import { Citation } from "@core/model";
import { mcpSourceDisplay } from "@core/retrieval";
import { toUserMessage } from "@core/errors";
import {
  chatOffersMcpTools,
  mcpTransportAvailable,
  resolveChatMcpServers,
  setChatMcpServerEnabled,
  type ChatMcpServer,
  type McpLaunchCheck,
  type McpServerProfile,
} from "@core/mcp";
import type { McpCatalogService } from "@application/use-cases/mcp";
import { RetrievedChunk } from "@core/model";
import { AnswerNoteWriter } from "./research/AnswerNoteWriter";
import { ToolOutputViewer } from "./toolOutputViewer";
import { describeToolCall } from "./toolCallView";
import type { ChainItem } from "@core/conversation";
import { IndexProfileSelectOption } from "./ChatComposer";
import { AttestPanel, renderChatWindowActions, renderPanelTabs } from "./ChatHeader";
import {
  disposeChatTranscript,
  patchActiveAssistantMessage,
  renderChatTranscript,
  renderFollowUps as renderChatFollowUps,
} from "./ChatTranscript";
import { RollbackLastTurnModal } from "./RollbackLastTurnModal";
import { rollbackRefusalText } from "./rollbackRefusalText";
import { lastTurnRefusal } from "@core/chat/lastTurn";
import { ChatTurnActionsController } from "./ChatTurnActionsController";
import type { ChatTranscriptOptions } from "./ChatTranscript";
import { ClarificationDrafts } from "./clarificationDrafts";
import { CitationPopoverController } from "./citations/CitationPopover";
import { ChatModelSelectOption } from "./ChatComposer";
import { formatCitationForChunk } from "./citations/citationFormatting";
import { DiagnosticReportModalController } from "@apps/obsidian/ui/diagnostics/modal";
import { RequestAttachments } from "./context/requestAttachments";
import { expandAttachedContextPaths, isContextDocumentPath } from "./context/attachmentPaths";
import {
  IndexSearchController,
  IndexSearchOptions,
  IndexSearchResult,
} from "@apps/obsidian/ui/index/IndexSearchController";
import { ResearchQuestionController } from "./research/ResearchQuestionController";
import type { SentPlanDecision } from "./deep-research/researchCardContext";
import { ResearchRegenerateController } from "./deep-research/researchRegenerateController";
import { RegenerateReportModal } from "./deep-research/RegenerateReportModal";
import type { RewriteReportRequest } from "./deep-research/researchCardContext";
import { ResearchExportController } from "./deep-research/researchExportController";
import type { PlanViewState } from "./deep-research/researchPlanViewState";
import { AnswerReveal } from "./AnswerReveal";
import { WorkflowUiStore } from "./workflow/index";
import { RunStatusController } from "./RunStatusController";
import { tickStageClocks } from "./deep-research/researchStageProgress";
import {
  availableResearchMode,
  chatModelProfileLabel,
  createDefaultChatSettings,
  resolveChatSettings,
} from "./chatViewHelpers";
import type { ChatWebPages, DocumentImageResolver } from "@application/ports";
import type { AttachedFileStore, ChatImageStore, ImageNormalizer } from "@application/ports";
import { RequestImages } from "./attachments/RequestImages";
import { imageRefusal } from "./attachments/imageRefusal";
import { isAttachedFilePath } from "@core/chat/attachedFile";
import type { Translate, UiTranslator } from "@adapters/i18n";
import {
  hasBuiltInSources,
  legacyIndexImageNotice,
  searchUnavailableMessage,
} from "./chatViewStatus";
import { contextWindowUsage } from "./contextWindowUsage";
import { ChatDisplayMessage, latestResearchRevisions } from "@core/conversation";
import { citationTarget } from "./conversationFormatting";
import { renderSavedChatsEmptyState } from "./history/SavedChatsPanel";
import { renderChatSetupRequired } from "./ChatSetupRequired";
import { SavedChatSessionController } from "./history/SavedChatSessionController";
import { SavedChatsPopoverController } from "./history/SavedChatsPopoverController";
import { ChatComposerController } from "./ChatComposerController";
import { SubAgentSessionsHost } from "./sub-agents/index";
import {
  McpApprovalsHost,
  type McpApprovalsSource,
  McpServersHost,
  mcpButtonState,
} from "./mcp/index";
import { ChatSourcesModal } from "./sources/ChatSourcesModal";
import type { ChatSourcesStatus } from "./sources/chatSourcesStatus";
import type { ChatPageReader } from "./sources/ChatPageReader";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";

export const ATTEST_CHAT_VIEW_TYPE = "attest-chat";

export type { IndexSearchOptions, IndexSearchResult };

export interface AttestChatCommandAction {
  contextPaths: readonly string[];
  question?: string;
  searchMode?: ResearchSearchMode;
  submit: boolean;
}

export interface AttestChatViewServices {
  createResearchService(
    chatModelProfileId?: string,
    indexProfileId?: string,
    searchMode?: ResearchSearchMode,
  ): ResearchService;
  isWebSearchEnabled(): boolean;
  getChatModel(): string;
  getAvailableChatModels(): string[];
  getChatModelProfiles(): ChatModelSelectOption[];
  getDefaultChatModelProfileId(): string;
  getDefaultIndexProfileId(): string;
  getDefaultSearchMode(): ResearchSearchMode;
  getDefaultResearchMode(): ResearchMode;
  getMcpServers(): McpServerProfile[];
  mcpChecks?: Pick<McpCatalogService, "subscribe" | "isChecking">;
  mcpApprovals?: McpApprovalsSource & { declineChat(chatSessionId: string): void };
  checkMcpServer(serverId: string): Promise<void>;
  mcpLaunchAllowed?: McpLaunchCheck;
  openMcpSettings(): void;
  getIndexProfiles(): IndexProfileSelectOption[];
  hasUsableIndex(indexProfileId?: string): boolean;
  getIndexSearchEmbedderWarning(indexProfileId: string): string | undefined;

  openIndexSettings(): void;
  openSetup(): void;
  openExternalUrl?(url: string): void | Promise<void>;

  resolveDocumentImage?(
    documentPath: string,
    locator: string,
    contentHash?: string,
    chatId?: string | null,
  ): ReturnType<DocumentImageResolver["resolve"]>;
  attachedFiles?: AttachedFileStore;
  chatImages?: ChatImageStore;
  imageNormalizer?: ImageNormalizer;
  searchIndex(options: IndexSearchOptions): Promise<IndexSearchResult>;
  sessions: ChatSessionManager;
  openChatWebPages?: (
    chatId: string,
    registry: ConversationSourceRegistry,
  ) => { pages: ChatWebPages; limitMb: number; reader?: ChatPageReader } | undefined;
  getChatSourcesStatus(chat: SavedChatSettings): ChatSourcesStatus;
  listSavedChats(): Promise<SavedChatSummary[]>;
  loadSavedChat(id: string): Promise<SavedChat | null>;
  renameSavedChat(id: string, title: string): Promise<void>;
  setSavedChatFavorite(id: string, isFavorite: boolean): Promise<void>;
  getTranslator(): UiTranslator;
  logError?: (error: unknown) => void;
  isDebugMode(): boolean;
  exportResearchReport?(
    report: ResearchReport,
    context: ResearchExportContext,
    folder?: string,
  ): Promise<{ path: string }>;
  getResearchExportFolder?(): string;
  shouldIncludeActiveFileContext(): boolean;
}

interface ResearchTurnMarks {
  sentTurns: Set<string>;
  sentDecisions: Map<string, SentPlanDecision>;
}

interface ResearchSubmissions {
  pending: Set<string>;
  views: Set<AttestChatView>;
}

const researchSubmissionsByManager = new WeakMap<ChatSessionManager, ResearchSubmissions>();

export class AttestChatView extends ItemView {
  private readonly services: AttestChatViewServices;

  /** Late-bound lookup so a language change applies on the next render. */
  private readonly t: Translate = (key, params) => this.services.getTranslator().t(key, params);
  private readonly citationPopover: CitationPopoverController;
  private sourcesModal?: ChatSourcesModal;
  private readonly diagnosticModal: DiagnosticReportModalController;
  private readonly answerNoteWriter: AnswerNoteWriter;
  private readonly toolOutputViewer: ToolOutputViewer;
  private readonly researchController: ResearchQuestionController;
  private readonly indexSearch: IndexSearchController;
  private readonly savedChatSession: SavedChatSessionController;
  private activePanel: AttestPanel = "chat";
  private editingMessageIndex: number | null = null;
  private readonly turnActions: ChatTurnActionsController;
  private unsubscribeSessions: (() => void) | null = null;
  private detachSessionView: (() => void) | null = null;
  private selectedSessionId: string | null = null;
  private toolbarEl: HTMLElement | null = null;
  private readonly researchTurnMarks = new Map<string, ResearchTurnMarks>();
  private readonly researchSubmissions: ResearchSubmissions;
  private readonly researchRegenerate: ResearchRegenerateController;
  private readonly researchReviewExclusions = new Map<string, Set<string>>();
  private readonly researchPlanViews = new Map<string, Map<string, PlanViewState>>();
  private readonly expandedResearchBranches = new Set<string>();
  private readonly researchExports: ResearchExportController | null;
  private readonly clarificationDrafts = new ClarificationDrafts();
  private readonly attachments: RequestAttachments;
  private readonly images?: RequestImages;

  private transcriptEl: HTMLElement | null = null;
  private stageClock: number | null = null;
  private followUpsEl: HTMLElement | null = null;
  private readonly composer: ChatComposerController;
  private readonly runStatus: RunStatusController;
  private readonly answerReveal = new AnswerReveal();
  private readonly workflowUiStore = new WorkflowUiStore();
  private readonly savedChatsPopover: SavedChatsPopoverController;
  private readonly subAgents: SubAgentSessionsHost;
  private readonly mcpServers: McpServersHost;
  private readonly mcpApprovals: McpApprovalsHost | null;
  private unsubscribeMcpChecks: (() => void) | null = null;
  private activeMessageRenderFrame: number | null = null;
  private workflowStale = false;
  private finalizingRenderFrame: number | null = null;
  private highlightTimer: number | null = null;
  private commandActionQueue: Promise<void> = Promise.resolve();

  constructor(leaf: WorkspaceLeaf, services: AttestChatViewServices) {
    super(leaf);
    this.services = services;
    this.researchSubmissions = researchSubmissionsByManager.get(services.sessions) ?? {
      pending: new Set(),
      views: new Set(),
    };
    researchSubmissionsByManager.set(services.sessions, this.researchSubmissions);
    this.citationPopover = new CitationPopoverController({
      hostEl: this.contentEl,
      t: this.t,
      onOpenChunk: (chunk) => void this.openRetrievedChunk(chunk),
    });
    this.images =
      services.chatImages && services.imageNormalizer
        ? new RequestImages({
            store: services.chatImages,
            normalizer: services.imageNormalizer,
            sessions: services.sessions,
            t: this.t,
            getRefusal: (sessionId) => {
              const settings = services.sessions.getSession(sessionId)?.chatSettings;
              return settings
                ? this.imageRefusal(settings.chatModelProfileId, settings.researchMode)
                : null;
            },
            onChanged: (sessionId) => {
              if (this.isSessionDisplayed(sessionId)) this.composer.renderAttachments();
            },
          })
        : undefined;
    this.attachments = new RequestAttachments({
      app: this.app,
      t: this.t,
      getDirection: () => this.services.getTranslator().direction,
      isMobile: Platform.isMobile,
      store: services.attachedFiles,
      images: this.images,
      sessions: services.sessions,
      logError: (error) => services.logError?.(error),
      onChanged: (sessionId) => {
        if (this.isSessionDisplayed(sessionId)) this.composer.renderAttachedContext();
        void this.saveCurrentChat(sessionId);
      },
    });
    this.diagnosticModal = new DiagnosticReportModalController(
      this.app,
      this.t,
      () => this.services.getTranslator().direction,
    );
    this.answerNoteWriter = new AnswerNoteWriter(this.app, this.t);
    this.toolOutputViewer = new ToolOutputViewer(this.app, this.t);
    this.savedChatSession = new SavedChatSessionController({
      listSavedChats: () => this.services.listSavedChats(),
      loadSavedChat: (id) => this.services.loadSavedChat(id),
      renameSavedChat: (id, title) => this.services.renameSavedChat(id, title),
      setSavedChatFavorite: (id, isFavorite) => this.services.setSavedChatFavorite(id, isFavorite),
    });
    this.savedChatsPopover = new SavedChatsPopoverController({
      hostEl: this.contentEl,
      getSavedChats: () => this.savedChatSession.savedChats,
      getCurrentChatId: () => this.session.chatId,
      t: this.t,
      onOpenChat: (id) => void this.loadSavedChat(id),
      onRenameChat: (id, title) => void this.renameSavedChat(id, title),
      onToggleFavorite: (id) => void this.toggleSavedChatFavorite(id),
      onDeleteChat: (id) => void this.deleteSavedChat(id),
      getChatStatus: (id) => this.chatStatus(id),
      onStopChat: (id) => this.stopChat(id),
      onForkChat: (id) => void this.turnActions.fork({ chatId: id }),
      refreshSavedChats: () => this.savedChatSession.refresh(),
    });
    this.turnActions = new ChatTurnActionsController({
      sessions: this.sessions,
      isDisplayed: (sessionId) => this.isSessionDisplayed(sessionId),
      t: this.t,
      notify: (message) => new Notice(message),
      chatTitle: (source) =>
        "sessionId" in source
          ? this.chatTitleOf(source.sessionId)
          : (this.savedChatSession.savedChats.find((chat) => chat.id === source.chatId)?.title ??
            ""),
      refreshSavedChats: async () => {
        await this.savedChatSession.refresh();
        this.refreshSavedChatsDisplay();
      },
      openFork: (chatId) => this.loadSavedChat(chatId, true),
      closeSubAgents: (sessionId) => this.subAgents.closeForChat(sessionId),
      restoreAttachments: (sessionId, attachments) => this.images?.restore(sessionId, attachments),
      resetViewState: () => {
        this.resetSessionViewState();
        this.editingMessageIndex = null;
      },
      renderAll: () => this.render(),
      focusComposer: () => {
        this.composer.resizeQuestionInput();
        this.composer.focusQuestionInput();
      },
      openRollbackModal: (preview, onConfirm) =>
        new RollbackLastTurnModal(this.app, {
          t: this.t,
          direction: this.services.getTranslator().direction,
          preview,
          onConfirm,
        }).open(),
    });
    this.subAgents = new SubAgentSessionsHost({
      app: this.app,
      t: this.t,
      getPort: (sessionId) => this.sessions.getSubAgentInspection(sessionId),
      getChatTitle: (sessionId) => this.chatTitleOf(sessionId),
      getDirection: () => this.services.getTranslator().direction,
      isDebugMode: () => this.services.isDebugMode(),
      notify: (message) => new Notice(message),
      onCountChange: () => this.composer.updateSubAgentsButton(),
      restoreFocus: () => {
        if (!this.composer.focusSubAgentsButton()) this.composer.focusQuestionInput();
      },
    });
    this.mcpApprovals = services.mcpApprovals
      ? new McpApprovalsHost({
          t: this.t,
          approvals: services.mcpApprovals,
          getSessionId: () => this.session.sessionId,
        })
      : null;
    this.mcpServers = new McpServersHost({
      app: this.app,
      t: this.t,
      desktop: Platform.isDesktop,
      ...(services.mcpLaunchAllowed ? { launchAllowed: services.mcpLaunchAllowed } : {}),
      checks: services.mcpChecks ?? { subscribe: () => () => undefined, isChecking: () => false },
      getDirection: () => this.services.getTranslator().direction,
      getServers: () => this.chatMcpServers(),
      isRunning: () => this.isRunning,
      getToollessModelName: () => this.toollessModelName(),
      setServerEnabled: (serverId, enabled) => this.setMcpServerEnabled(serverId, enabled),
      setServersEnabled: (enabled) => this.setMcpServersEnabled(enabled),
      checkServer: (serverId) => this.services.checkMcpServer(serverId),
      resetServers: () => this.resetMcpServers(),
      openSettings: () => this.services.openMcpSettings(),
      onServersChanged: () => {
        this.composer.updateMcpButton();
        this.composer.updateSubmitAvailability();
      },
      restoreFocus: () => {
        if (!this.composer.focusMcpButton()) this.composer.focusQuestionInput();
      },
    });
    this.runStatus = new RunStatusController({
      session: () => this.session,
      t: this.t,
      locale: () => this.services.getTranslator().locale,
      getContextWindowUsage: () => this.getContextWindowUsage(),
      getLine: () => this.composer.statusLine,
      registerInterval: (id) => this.registerInterval(id),
    });
    this.composer = new ChatComposerController({
      getSettings: () => this.currentChatSettings,
      getAvailableModels: () => this.services.getChatModelProfiles(),
      getAvailableIndexes: () => this.services.getIndexProfiles(),
      getContextFilePaths: () =>
        this.app.vault
          .getFiles()
          .filter((file) => isContextDocumentPath(file.path))
          .map((file) => file.path)
          .sort(),
      getResearchMode: () => this.currentResearchMode,
      getResearch: () => this.session.deepResearch,
      onUpdateResearchDepth: (sessionId, preset) =>
        void this.updateResearchDepth(sessionId, preset),
      onUpdateThinkingLevel: (sessionId, level) => void this.updateThinkingLevel(sessionId, level),
      getAttachedContextPaths: () => this.attachedContextPaths,
      getActiveFilePath: () => this.app.workspace.getActiveFile()?.path,
      shouldIncludeActiveFileContext: () => this.services.shouldIncludeActiveFileContext(),
      isRunning: () => this.isRunning,
      isLocked: () => this.isSetupRequired,
      getDraft: () => this.session.draft,
      onDraftChange: (draft) => this.sessions.update(this.session.sessionId, { draft }),
      onContextWindowChanged: () => this.runStatus.refresh({ forceContext: true }),
      getSearchUnavailableMessage: () => this.getSearchUnavailableMessage(),
      t: this.t,
      onSubmit: () => {
        const activeFilePath = this.app.workspace.getActiveFile()?.path ?? null;
        this.composer.renderAttachedContext(activeFilePath);
        void this.researchController.submitQuestion(activeFilePath);
      },
      onStop: () => {
        this.researchController.stopRunningQuestion();
        this.composer.setStopping();
      },
      onOpenContextPicker: () => void this.attachments.open(this.session.sessionId),
      onRemoveContextPath: (path) => this.attachments.remove(this.session.sessionId, path),
      getAttachments: () => this.images?.list(this.session.sessionId) ?? [],
      onAddImages: (files) => this.attachments.add(this.session.sessionId, files, []),
      onAddFiles: (files) => this.attachments.add(this.session.sessionId, [], files),
      onRemoveAttachment: (id) => void this.images?.remove(this.session.sessionId, id),
      supportsImages: () =>
        this.imageRefusal(
          this.currentChatSettings.chatModelProfileId,
          this.currentChatSettings.researchMode,
        ) === null,
      getThumbnailOptions: () => ({
        app: this.app,
        t: this.t,
        getDirection: () => this.services.getTranslator().direction,
        chatImages: { read: (id) => this.sessions.readChatImage(this.session.sessionId, id) },
      }),
      onUpdateModel: (model) => void this.updateChatModel(model),
      onUpdateIndex: (indexProfileId) => void this.updateIndexProfile(indexProfileId),
      onUpdateContextMode: (contextMode) => void this.updateContextMode(contextMode),
      onUpdateSearchMode: (searchMode) => void this.updateSearchMode(searchMode),
      onUpdateResearchMode: (mode) => void this.updateResearchMode(mode),
      getActiveSubAgentCount: () => this.subAgents.activeCount,
      hasSubAgentRuns: () => this.subAgents.hasAgentRuns,
      onOpenSubAgents: (sessionId) => this.subAgents.open(sessionId),
      getMcpButtonState: () =>
        mcpButtonState({
          servers: this.chatMcpServers(),
          desktop: Platform.isDesktop,
          modelToolless: this.toollessModelName() !== null,
          ...(services.mcpLaunchAllowed ? { launchAllowed: services.mcpLaunchAllowed } : {}),
        }),
      onOpenMcp: () => this.mcpServers.open(),
    });
    this.researchExports = services.exportResearchReport
      ? new ResearchExportController({
          exportReport: (researchId, folder) => this.exportResearch(researchId, folder),
          defaultFolder: () => services.getResearchExportFolder?.() ?? "",
          requestRedisplay: () => this.renderMessages(),
        })
      : null;
    this.researchRegenerate = new ResearchRegenerateController({
      app: this.app,
      t: this.t,
      getDirection: () => this.services.getTranslator().direction,
      getActiveResearch: (sessionId) => {
        const research = researchSectionView(this.sessions.getSession(sessionId)?.deepResearch);
        return research.status === "ready" ? research.active : null;
      },
      isRunning: (sessionId) => this.researchTurnInProgress(sessionId),
      hasSentTurn: (sessionId, key) =>
        this.researchTurnMarks.get(sessionId)?.sentTurns.has(key) === true,
    });
    this.researchController = new ResearchQuestionController({
      getSessionId: () => this.session.sessionId,
      isSessionDisplayed: (sessionId) => this.isSessionDisplayed(sessionId),
      getQuestionInput: () => this.composer.getQuestionInput(),
      clearQuestionInput: () => this.composer.clearQuestionInput(),
      getMessages: (sessionId) => this.settingsOwner(sessionId).messages,
      getResearchMode: (sessionId) =>
        this.sessions.getSession(sessionId)?.chatSettings.researchMode,
      getResearchState: (sessionId) =>
        researchSectionView(this.sessions.getSession(sessionId)?.deepResearch),
      setMessages: (sessionId, messages) => {
        this.sessions.update(sessionId, { messages });
      },
      getModelInputValue: () => this.composer.getModel(),
      getCurrentModel: (sessionId) => this.settingsOf(sessionId).chatModelProfileId,
      getCurrentModelLabel: (sessionId) => this.getCurrentChatModelLabel(sessionId),
      getContextLimitTokens: (sessionId) => this.getContextLimitTokens(sessionId),
      getReservedOutputTokens: (sessionId) => this.getReservedOutputTokens(sessionId),
      isRunning: () => this.isRunning,
      updateChatModel: (sessionId, model) => this.updateChatModel(model, sessionId),
      saveCurrentChat: (sessionId) => this.saveCurrentChat(sessionId),
      createResearchService: (sessionId) => {
        const chatSettings = this.settingsOf(sessionId);
        return this.services.createResearchService(
          chatSettings.chatModelProfileId,
          chatSettings.indexProfileId,
          this.mcpToolsOffered(chatSettings)
            ? "none"
            : this.isSessionDisplayed(sessionId)
              ? this.getSearchMode()
              : (chatSettings.searchMode ?? this.getSearchMode()),
        );
      },
      startRun: (sessionId, request) => this.startRun(sessionId, request),
      stopRun: () => this.stopChatSession(this.session.sessionId),
      getActiveFilePath: () => this.app.workspace.getActiveFile()?.path,
      shouldIncludeActiveFileContext: () => this.services.shouldIncludeActiveFileContext(),
      shouldIncludeContextDiagnostics: () => this.services.isDebugMode(),
      getContextPaths: (sessionId) =>
        expandAttachedContextPaths(
          this.settingsOwner(sessionId).attachedContextPaths,
          this.app.vault.getFiles().map((file) => file.path),
        ),
      getAttachedPaths: (sessionId) => this.settingsOwner(sessionId).attachedContextPaths,
      settleContextPaths: (sessionId) => this.attachments.settled(sessionId),
      getAttachments: (sessionId) => this.images?.list(sessionId) ?? [],
      holdAttachments: (sessionId, taken) => this.images?.hold(sessionId, taken) ?? (() => {}),
      clearAttachments: (sessionId, sent) => this.images?.clearSent(sessionId, sent),
      getImageRefusal: (model, mode) => this.imageRefusal(model, mode),
      clearContextPaths: (sessionId, sent) => {
        this.attachments.clearSent(sessionId, sent);
        if (this.isSessionDisplayed(sessionId)) this.composer.renderAttachedContext();
      },
      getSearchUnavailableMessage: () => this.getSearchUnavailableMessage(),
      setEditingMessageIndex: (index) => {
        this.editingMessageIndex = index;
      },
      setProgressStatus: (message) => this.composer.setProgressStatus(message),
      renderMessages: () => this.renderMessages(),
      onCompacted: (sessionId, count, automatic) =>
        this.sessions.recordCompaction(sessionId, count, automatic),
      t: this.t,
    });
    this.indexSearch = new IndexSearchController({
      getIndexProfiles: () => this.services.getIndexProfiles(),
      getSelectedIndexProfileId: () => this.currentChatSettings.indexProfileId ?? "",
      getEmbedderWarning: (indexProfileId) =>
        this.services.getIndexSearchEmbedderWarning(indexProfileId),
      searchIndex: (options) => this.services.searchIndex(options),
      onOpenChunk: (chunk) => void this.openRetrievedChunk(chunk),
      t: this.t,
    });
  }

  private get sessions(): ChatSessionManager {
    return this.services.sessions;
  }

  /**
   * The session this view displays, created on demand for a fresh empty chat.
   * Selection belongs to the view, so a second leaf never redirects this one.
   */
  private get session(): ChatSessionState {
    const selected = this.displayedSession;
    if (selected) return selected;
    const created = this.sessions.createSession(createDefaultChatSettings(this.services));
    this.selectSession(created.sessionId);
    return created;
  }

  private isSessionDisplayed(sessionId: string): boolean {
    return this.selectedSessionId === sessionId;
  }

  /** Session state for a scoped operation, falling back to the displayed chat. */
  private settingsOwner(sessionId: string): ChatSessionState {
    return this.sessions.getSession(sessionId) ?? this.session;
  }

  private settingsOf(sessionId: string): SavedChatSettings {
    return this.settingsOwner(sessionId).chatSettings;
  }

  private selectSession(sessionId: string): void {
    const previous = this.selectedSessionId;
    if (previous !== sessionId) {
      this.resetSessionViewState();
    }
    this.selectedSessionId = sessionId;
    if (previous && previous !== sessionId) this.clearIdleResearchTurnMarks(previous);
    this.subAgents.select(sessionId);
    this.mcpServers.select(sessionId);
    this.sessions.noteDisplayed(sessionId);
  }

  private resetSessionViewState(): void {
    this.researchRegenerate.close();
    this.runStatus.resetForChat();
    this.answerReveal.clear();
    this.workflowUiStore.clear();
  }

  get displayedSession(): ChatSessionState | undefined {
    return this.selectedSessionId ? this.sessions.getSession(this.selectedSessionId) : undefined;
  }

  private get messages(): ChatDisplayMessage[] {
    return this.session.messages;
  }

  private set messages(messages: ChatDisplayMessage[]) {
    this.sessions.update(this.session.sessionId, { messages });
  }

  private get lastAnswer(): ResearchAnswer | null {
    return this.session.lastAnswer;
  }

  private set lastAnswer(lastAnswer: ResearchAnswer | null) {
    this.sessions.update(this.session.sessionId, { lastAnswer });
  }

  private get sourceRegistry(): ConversationSourceRegistry {
    return this.session.sourceRegistry;
  }

  private set sourceRegistry(sourceRegistry: ConversationSourceRegistry) {
    this.sessions.update(this.session.sessionId, { sourceRegistry });
  }

  private get attachedContextPaths(): string[] {
    return this.session.attachedContextPaths;
  }

  private set attachedContextPaths(attachedContextPaths: string[]) {
    this.sessions.update(this.session.sessionId, { attachedContextPaths });
  }

  private get currentChatSettings(): SavedChatSettings {
    return this.session.chatSettings;
  }

  private set currentChatSettings(chatSettings: SavedChatSettings) {
    this.sessions.update(this.session.sessionId, { chatSettings });
  }

  private get currentResearchMode(): ResearchMode {
    return this.currentChatSettings.researchMode ?? "instant";
  }

  private get isSetupRequired(): boolean {
    return this.services.getChatModelProfiles().length === 0;
  }

  private get isRunning(): boolean {
    return isNonTerminalChatSessionStatus(this.session.status);
  }

  getViewType(): string {
    return ATTEST_CHAT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Attest";
  }

  getIcon(): string {
    return "bot-message-square";
  }

  async onOpen(): Promise<void> {
    this.researchSubmissions.views.add(this);
    this.selectedSessionId = this.sessions.resumableSessionId;
    this.detachSessionView = this.sessions.attachView(() => this.selectedSessionId);
    this.unsubscribeSessions = this.sessions.subscribe((change) => this.onSessionChange(change));
    this.unsubscribeMcpChecks =
      this.services.mcpChecks?.subscribe(() => {
        this.composer.updateMcpButton();
        this.composer.updateSubmitAvailability();
      }) ?? null;
    this.mcpApprovals?.attach();
    await this.savedChatSession.refresh();
    this.render();
    void this.sessions.markViewed(this.session.sessionId);
  }

  /**
   * Detaches presentation only. Runtime sessions belong to the plugin, so
   * closing the tab must never cancel a run or drop session state.
   */
  async onClose(): Promise<void> {
    this.researchSubmissions.views.delete(this);
    this.unsubscribeSessions?.();
    this.unsubscribeSessions = null;
    this.unsubscribeMcpChecks?.();
    this.unsubscribeMcpChecks = null;
    this.detachSessionView?.();
    this.detachSessionView = null;
    this.syncStageClock(false);
    this.runStatus.resetForChat();
    this.runStatus.dispose();
    this.answerReveal.clear();
    if (this.activeMessageRenderFrame !== null) {
      window.cancelAnimationFrame(this.activeMessageRenderFrame);
      this.activeMessageRenderFrame = null;
    }
    if (this.finalizingRenderFrame !== null) {
      window.cancelAnimationFrame(this.finalizingRenderFrame);
      this.finalizingRenderFrame = null;
    }
    if (this.highlightTimer !== null) {
      window.clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
    this.citationPopover.close();
    this.diagnosticModal.close();
    this.sourcesModal?.close();
    this.sourcesModal = undefined;
    this.researchRegenerate.dispose();
    this.researchTurnMarks.clear();
    this.researchPlanViews.clear();
    this.savedChatsPopover.close();
    this.subAgents.dispose();
    this.mcpServers.dispose();
    this.mcpApprovals?.dispose();
    if (this.transcriptEl) {
      disposeChatTranscript(this.transcriptEl);
      this.transcriptEl = null;
    }
    this.toolbarEl = null;
    this.composer.dispose();
    this.images?.dispose();
    this.contentEl.empty();
  }

  async reloadAfterChatsDeleted(): Promise<void> {
    const selected = this.selectedSessionId;
    await this.savedChatSession.refresh();
    if (selected && !this.sessions.getSession(selected)) this.subAgents.closeForChat(selected);
    this.render();
  }

  redisplay(): void {
    this.render();
    this.sourcesModal?.refreshStatus();
    this.mcpServers.refresh();
  }

  /** Applies the setup model to a new chat or one whose model is unavailable. */
  applySetupModel(modelId: string): void {
    const currentModelAvailable = this.services
      .getChatModelProfiles()
      .some(
        (profile) =>
          profile.id === this.currentChatSettings.chatModelProfileId && !profile.isSuspended,
      );
    if (!this.isRunning && (this.session.messages.length === 0 || !currentModelAvailable)) {
      this.currentChatSettings =
        !this.currentChatSettings.chatModelProfileId && this.session.messages.length === 0
          ? createDefaultChatSettings(this.services)
          : { ...this.currentChatSettings, chatModelProfileId: modelId };
    }
    this.redisplay();
  }

  /** The leaf reports its size only once it is laid out; the question field is sized from that. */
  onResize(): void {
    this.composer.resizeQuestionInput();
  }

  runCommand(action: AttestChatCommandAction): Promise<void> {
    const run = this.commandActionQueue.then(() => this.executeCommand(action));
    this.commandActionQueue = run.catch(() => {});
    return run;
  }

  private async executeCommand(action: AttestChatCommandAction): Promise<void> {
    if (this.isRunning) await this.startNewChat();

    if (this.activePanel !== "chat") {
      this.activePanel = "chat";
      this.render();
    }

    this.attachedContextPaths = Array.from(
      new Set([
        ...this.attachedContextPaths,
        ...action.contextPaths.filter((path) => isContextDocumentPath(path)),
      ]),
    );
    this.composer.renderAttachedContext();

    if (action.searchMode) {
      await this.updateSearchMode(action.searchMode);
      this.composer.setSearchMode(action.searchMode);
    }

    if (action.question !== undefined) {
      this.composer.setQuestionInput(action.question);
    } else {
      this.composer.focusQuestionInput();
    }

    if (action.submit) {
      const activeFilePath = this.app.workspace.getActiveFile()?.path ?? null;
      this.composer.renderAttachedContext(activeFilePath);
      await this.researchController.submitQuestion(activeFilePath);
    } else {
      await this.saveCurrentChat();
    }
  }

  private render(animateFork = false): void {
    this.diagnosticModal.close();
    this.closeHistoryPopover();
    if (this.transcriptEl) {
      disposeChatTranscript(this.transcriptEl);
    }
    this.contentEl.empty();
    this.toolbarEl = null;
    this.contentEl.addClass("attest-chat-view");
    this.contentEl.setAttr("dir", this.services.getTranslator().direction);
    this.adoptDefaultsAfterSetup();
    if (!this.services.isDebugMode() || this.isSetupRequired) {
      this.activePanel = "chat";
    }

    const root = this.contentEl.createDiv({ cls: "attest-chat" });
    const header = root.createDiv({ cls: "attest-chat__header" });
    header.createEl("h2", { text: "Attest" });
    renderPanelTabs(header, this.headerOptions());

    const chatPanel = root.createDiv({
      cls: `attest-chat__panel${this.activePanel === "chat" ? "" : " is-hidden"}`,
    });
    this.toolbarEl = chatPanel.createDiv({ cls: "attest-chat__toolbar" });
    renderChatWindowActions(this.toolbarEl, this.headerOptions());

    this.transcriptEl = chatPanel.createDiv({
      cls: animateFork ? "attest-chat__transcript is-fork-opening" : "attest-chat__transcript",
      attr: { role: "log", "aria-live": "polite" },
    });

    this.mcpApprovals?.mount(chatPanel);

    const results = chatPanel.createDiv({ cls: "attest-chat__results" });
    this.followUpsEl = results.createDiv({ cls: "attest-chat__followups" });

    this.subAgents.select(this.session.sessionId);
    this.mcpServers.select(this.session.sessionId);
    this.subAgents.setDebugMode(this.services.isDebugMode());
    this.composer.render(chatPanel, this.session.sessionId);
    this.subAgents.composerRendered();

    if (this.services.isDebugMode() && !this.isSetupRequired) {
      const indexSearchRoot = root.createDiv({
        cls: `attest-index-search${this.activePanel === "indexSearch" ? "" : " is-hidden"}`,
      });
      this.indexSearch.render(indexSearchRoot);
    }
    this.renderMessages();
    this.renderAnswerDetails();
    this.runStatus.refresh();
  }

  private renderForkOrigin(transcript: HTMLElement, parentId: string): void {
    const previous = transcript.lastElementChild;
    if (previous?.classList.contains("attest-chat__message--assistant")) {
      previous.classList.add("is-before-fork-origin");
    }
    const origin = transcript.createDiv({ cls: "attest-chat__fork-origin" });
    const button = origin.createEl("button", { attr: { type: "button" } });
    const icon = button.createSpan({ attr: { "aria-hidden": "true" } });
    setIcon(icon, "git-fork");
    button.createSpan({ text: this.t("chat.fork.origin") });
    const parent = this.savedChatSession.savedChats.find((chat) => chat.id === parentId);
    if (parent) button.title = parent.title;
    button.addEventListener("click", () => void this.loadSavedChat(parentId));
  }

  private renderToolbarActions(): void {
    if (!this.toolbarEl) return;
    this.toolbarEl.empty();
    renderChatWindowActions(this.toolbarEl, this.headerOptions());
  }

  private headerOptions(): Parameters<typeof renderPanelTabs>[1] {
    return {
      activePanel: this.activePanel,
      hasSourcesIndex: Boolean(this.services.openChatWebPages),
      hasCompletedAnswer:
        this.lastAnswer !== null ||
        this.messages.some(
          (message) => message.role === "assistant" && message.answer !== undefined,
        ),
      hasMessages: this.messages.length > 0,
      isDebugMode: this.services.isDebugMode(),
      historyActivity: this.sessions.activity(this.savedChatSession.savedChats),
      disabled: this.isSetupRequired,
      t: this.t,
      onPanelChange: (panel) => {
        this.activePanel = this.services.isDebugMode() ? panel : "chat";
        this.render();
      },
      onOpenHistory: (anchorEl) => {
        void this.toggleHistoryPopover(anchorEl);
      },
      onOpenSources: () => this.openSourcesModal(),
      onOpenDiagnostics: () => this.openChatDiagnostics(),
      onNewChat: () => {
        void this.startNewChat();
      },
    };
  }

  private openChatDiagnostics(): void {
    this.diagnosticModal.openChat({
      title: () => inferChatTitle(this.session.messages),
      messages: () => this.session.messages,
      journal: () => this.session.diagnosticJournal,
      running: () => this.session.activeRunId !== null,
    });
  }

  private async startNewChat(): Promise<void> {
    const previous = this.session;
    const created = this.sessions.createSession(createDefaultChatSettings(this.services));
    this.selectSession(created.sessionId);
    this.editingMessageIndex = null;
    this.closeHistoryPopover();
    this.render();
    await this.saveCurrentChat(previous.sessionId);
    if (previous.sessionId !== this.selectedSessionId) {
      this.sessions.discardSession(previous.sessionId);
    }
    await this.savedChatSession.refresh();
    if (this.isSessionDisplayed(created.sessionId)) {
      this.renderToolbarActions();
      this.renderMessages();
    }
  }

  private openSourcesModal(targetRevisionId?: string): void {
    this.sourcesModal?.close();
    const { chatId, sessionId } = this.session;
    let chatSettings = this.currentChatSettings;
    const registry = this.sourceRegistry;
    const index = chatId ? this.services.openChatWebPages?.(chatId, registry) : undefined;
    const modal = new ChatSourcesModal(
      this.app,
      registry,
      this.t,
      () => this.services.getTranslator().direction,
      {
        ...index,
        status: () => {
          chatSettings = this.sessions.getSession(sessionId)?.chatSettings ?? chatSettings;
          return this.services.getChatSourcesStatus(chatSettings);
        },
        targetRevisionId,
        logError: this.services.logError,
        onClosed: () => {
          if (this.sourcesModal === modal) this.sourcesModal = undefined;
        },
        onNavigateMessage: (messageId) => this.navigateToMessage(messageId),
        onOpenChunk: (chunk) => void this.openRetrievedChunk(chunk),
      },
    );
    this.sourcesModal = modal;
    modal.open();
  }

  private navigateToMessage(messageId: string): void {
    const messageEl = Array.from(
      this.transcriptEl?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [],
    ).find((element) => element.dataset.messageId === messageId);
    if (!messageEl) return;
    messageEl.scrollIntoView({ block: "center", behavior: "smooth" });
    messageEl.addClass("is-highlighted");
    if (this.highlightTimer !== null) window.clearTimeout(this.highlightTimer);
    this.highlightTimer = window.setTimeout(() => {
      this.highlightTimer = null;
      messageEl.removeClass("is-highlighted");
    }, 1_500);
  }

  private renderMessages(): void {
    if (!this.transcriptEl) {
      return;
    }

    if (this.isSetupRequired) {
      disposeChatTranscript(this.transcriptEl);
      this.transcriptEl.empty();
      renderChatSetupRequired(this.transcriptEl, {
        t: this.t,
        onOpenSetup: () => this.services.openSetup(),
      });
      return;
    }

    renderChatTranscript(this.transcriptEl, this.transcriptOptions());
  }

  /** A chat created before any model existed picks up the defaults once setup has produced them. */
  private adoptDefaultsAfterSetup(): void {
    const session = this.session;
    if (
      this.isSetupRequired ||
      session.messages.length > 0 ||
      session.chatSettings.chatModelProfileId !== ""
    ) {
      return;
    }
    this.currentChatSettings = createDefaultChatSettings(this.services);
  }

  /** Ticks the clocks of running research stages once a second while research activity exists. */
  private syncStageClock(active: boolean): void {
    if (active && this.stageClock === null) {
      this.stageClock = window.setInterval(() => {
        if (this.transcriptEl) tickStageClocks(this.transcriptEl, Date.now());
      }, 1000);
    }
    if (!active && this.stageClock !== null) {
      window.clearInterval(this.stageClock);
      this.stageClock = null;
    }
  }

  /**
   * Schedules one patch of the active message. Only a frame that follows a change of the timeline
   * data rebuilds the timeline; answer text and the frames that keep the reveal going patch the
   * answer alone.
   */
  private scheduleActiveMessageRender(source: "data" | "text" | "reveal" = "data"): void {
    if (source === "data") this.workflowStale = true;
    const sessionId = this.session.sessionId;
    if (this.activeMessageRenderFrame !== null) {
      this.sessions.recordRender(sessionId, "coalesced");
      return;
    }
    this.activeMessageRenderFrame = window.requestAnimationFrame(() => {
      this.activeMessageRenderFrame = null;
      this.sessions.recordRender(sessionId, "markdown");
      const workflow = this.workflowStale;
      this.workflowStale = false;
      if (
        !this.transcriptEl ||
        !patchActiveAssistantMessage(this.transcriptEl, this.transcriptOptions(), { workflow })
      ) {
        this.renderMessages();
      }
      if (this.answerReveal.pending() && (this.isRunning || this.answerReveal.draining())) {
        this.scheduleActiveMessageRender("reveal");
      } else if (this.answerReveal.settleDrain()) {
        this.renderMessages();
      }
    });
  }

  private transcriptOptions(): ChatTranscriptOptions {
    this.composer.syncResearchDepth();
    const { sessionId, deepResearch, forkedFromChatId, forkedAtTimelineSequence } = this.session;
    this.clearIdleResearchTurnMarks(sessionId);
    const { sentTurns, sentDecisions } = this.researchTurnsOf(sessionId);
    const researchTurnInProgress = () => this.researchTurnInProgress(sessionId);
    const research = researchSectionView(deepResearch);
    const activeResearch = research.status === "ready" ? research.active : null;
    this.researchRegenerate.sync(sessionId, activeResearch);
    const planViews = this.researchPlanViews.get(sessionId) ?? new Map<string, PlanViewState>();
    this.researchPlanViews.set(sessionId, planViews);
    return {
      app: this.app,
      markdownContext: this,
      messages: this.messages,
      subAgentDispatches: this.session.subAgentDispatches,
      subAgentNotices: this.session.subAgentNotices,
      editingMessageIndex: this.editingMessageIndex,
      assistantLabel: this.getCurrentChatModelLabel() || this.t("chat.message.assistant"),
      isDebugMode: this.services.isDebugMode(),
      t: this.t,
      locale: this.services.getTranslator().locale,
      getDirection: () => this.services.getTranslator().direction,
      renderEmptyState: (containerEl) => this.renderEmptyChatState(containerEl),
      ...(forkedFromChatId && forkedAtTimelineSequence
        ? {
            forkOrigin: {
              beforeSequence: forkedAtTimelineSequence,
              render: (containerEl: HTMLElement) =>
                this.renderForkOrigin(containerEl, forkedFromChatId),
            },
          }
        : {}),
      onEditQuestion: (index) => {
        this.editingMessageIndex = index >= 0 ? index : null;
        this.renderMessages();
      },
      onSubmitEditedQuestion: (index, value) =>
        void this.researchController.submitEditedQuestion(index, value),
      onOpenCitationPopover: (anchorEl, ref) => this.citationPopover.open(anchorEl, ref),
      onScheduleCitationPopoverClose: (key) => this.citationPopover.scheduleClose(key),
      onScrollCitationBlockIntoView: (key) => this.citationPopover.scrollBlockIntoView(key),
      onOpenRegistryRevision: (revisionId) => this.openSourcesModal(revisionId),
      onOpenChunk: (chunk) => void this.openRetrievedChunk(chunk),
      onOpenToolOutput: (item) => void this.openToolOutput(item),
      onOpenSubAgentSession: (sessionId) => this.subAgents.open(sessionId),
      workflowUiStore: this.workflowUiStore,
      foldFinishedRuns: true,
      requestRender: () => this.renderMessages(),
      research: {
        view: research,
        t: this.t,
        sentTurns,
        sentDecisions,
        reviewExclusions: this.researchReviewExclusions,
        planViews,
        expandedBranches: this.expandedResearchBranches,
        showBranchScope: hasBuiltInSources({
          hasUsableIndex: this.services.hasUsableIndex(this.settingsOf(sessionId).indexProfileId),
          searchMode: this.settingsOf(sessionId).searchMode ?? this.getSearchMode(),
          isWebSearchEnabled: this.services.isWebSearchEnabled(),
        }),
        latestRevisions: latestResearchRevisions(this.session.messages),
        get running() {
          return researchTurnInProgress();
        },
        activity: this.session.researchActivity,
        planMode: (researchId) =>
          planModeOf(this.settingsOf(sessionId).researchPlanMode, researchId),
        onPlanMode: (researchId, mode) =>
          void this.updateResearchPlanMode(sessionId, researchId, mode),
        onTurn: (input, label) => void this.submitResearchTurn(sessionId, input, label),
        onRegeneratePlan: (request) => {
          if (this.isSessionDisplayed(sessionId))
            this.researchRegenerate.open(sessionId, request, activeResearch);
        },
        onRewriteReport: (request) => {
          if (this.isSessionDisplayed(sessionId)) this.openReportRegeneration(request);
        },
        onEditPlan: (request) => this.sessions.editResearchPlan(this.session.sessionId, request),
        onOpenSubAgentSession: (sessionId) => this.subAgents.open(sessionId),
        ...(this.researchExports ? { exports: this.researchExports } : {}),
      },
      clarification: {
        t: this.t,
        running: this.isRunning,
        drafts: this.clarificationDrafts,
        requestRedisplay: () => this.renderMessages(),
        onReply: (text, reply) => this.researchController.submitClarificationReply(text, reply),
      },
      answerReveal: (message) =>
        (this.isRunning || this.answerReveal.draining()) && message === this.messages.at(-1)
          ? this.answerReveal.view(message, performance.now())
          : undefined,
      onHighlightCitation: (key, highlighted) =>
        this.citationPopover.setHighlight(key, highlighted),
      onSaveAnswerToNewNote: (answer) => void this.saveAnswerToNewNote(answer),
      forkAction:
        !this.isRunning && this.session.chatId !== null
          ? () => void this.turnActions.fork({ sessionId })
          : undefined,
      rollbackAction: this.rollbackActionOf(
        sessionId,
        activeResearch ? activeResearch.updatedAt : null,
      ),
      onAppendAnswerToActiveNote: (answer) => void this.appendAnswerToActiveNote(answer),
      ...(this.services.resolveDocumentImage
        ? {
            documentImages: {
              resolve: (path, locator, hash) =>
                this.services.resolveDocumentImage!(path, locator, hash, this.session.chatId),
            },
          }
        : {}),
      chatImages: { read: (id) => this.sessions.readChatImage(this.session.sessionId, id) },
    };
  }

  private rollbackActionOf(
    sessionId: string,
    researchUpdatedAt: string | null,
  ): ChatTranscriptOptions["rollbackAction"] {
    if (this.isRunning || this.session.chatId === null) return undefined;
    const refusal = lastTurnRefusal(this.messages, researchUpdatedAt);
    return {
      disabledReason: refusal ? rollbackRefusalText(refusal, this.t) : null,
      onRollback: () => void this.turnActions.rollback(sessionId),
    };
  }

  private openReportRegeneration(request: RewriteReportRequest): void {
    new RegenerateReportModal(this.app, {
      t: this.t,
      direction: this.services.getTranslator().direction,
      onConfirm: (instruction) => request.send(instruction),
    }).open();
  }

  private renderAnswerDetails(): void {
    this.renderToolbarActions();
    this.renderFollowUps(this.isSetupRequired ? [] : (this.lastAnswer?.followUpQuestions ?? []));
  }

  private renderEmptyChatState(containerEl: HTMLElement): void {
    renderSavedChatsEmptyState(containerEl, {
      savedChats: this.savedChatSession.savedChats,
      t: this.t,
      onOpenChat: (id) => void this.loadSavedChat(id),
      onViewAll: (anchorEl) => void this.toggleHistoryPopover(anchorEl),
      onRenameChat: (id, title) => this.renameSavedChat(id, title),
      onToggleFavorite: (id) => this.toggleSavedChatFavorite(id),
      onDeleteChat: (id) => this.deleteSavedChat(id),
      getChatStatus: (id) => this.chatStatus(id),
      onStopChat: (id) => this.stopChat(id),
      onForkChat: (id) => this.turnActions.fork({ chatId: id }),
    });
  }

  private renderFollowUps(followUps: string[]): void {
    if (!this.followUpsEl) {
      return;
    }

    renderChatFollowUps(
      this.followUpsEl,
      followUps,
      (question) => {
        this.composer.setQuestionInput(question);
      },
      this.t,
    );
  }

  private async toggleHistoryPopover(anchorEl: HTMLElement): Promise<void> {
    await this.savedChatsPopover.toggle(anchorEl);
  }

  private async renameSavedChat(id: string, title: string): Promise<void> {
    await this.savedChatSession.rename(id, title);
    if (this.savedChatsPopover.isOpen()) {
      this.savedChatsPopover.render();
    } else {
      this.renderMessages();
    }
  }

  private async deleteSavedChat(id: string): Promise<void> {
    if (!this.sessions.canDeleteChat(id)) {
      new Notice(this.t("chat.session.deleteBlocked"));
      return;
    }

    const deletedSessionId = this.sessions.getSessionByChatId(id)?.sessionId;
    try {
      await this.sessions.deleteChat(id);
    } catch (error) {
      new Notice(
        this.sessions.canDeleteChat(id)
          ? toUserMessage(error)
          : this.t("chat.session.deleteBlocked"),
      );
      this.refreshSavedChatsDisplay();
      return;
    }

    if (deletedSessionId !== undefined) {
      this.subAgents.closeForChat(deletedSessionId);
      this.mcpServers.closeForChat(deletedSessionId);
      this.services.mcpApprovals?.declineChat(deletedSessionId);
    }
    await this.savedChatSession.refresh();
    this.refreshSavedChatsDisplay();
    new Notice(this.t("chat.notice.chatDeleted"));
  }

  private refreshSavedChatsDisplay(): void {
    if (this.savedChatsPopover.isOpen()) {
      this.savedChatsPopover.render();
    } else {
      this.render();
    }
  }

  private async toggleSavedChatFavorite(id: string): Promise<void> {
    const chat = this.savedChatSession.savedChats.find((summary) => summary.id === id);
    if (!chat) {
      return;
    }

    await this.savedChatSession.setFavorite(id, !chat.isFavorite);
    if (this.savedChatsPopover.isOpen()) {
      this.savedChatsPopover.render();
    } else {
      this.renderMessages();
    }
  }

  private closeHistoryPopover(): void {
    this.savedChatsPopover.close();
  }

  private async loadSavedChat(id: string, animateFork = false): Promise<void> {
    const existing = this.sessions.getSessionByChatId(id);
    if (!existing) {
      const chat = await this.savedChatSession.load(id);

      if (!chat) {
        new Notice(this.t("chat.notice.savedChatNotFound"));
        await this.savedChatSession.refresh();
        this.render();
        return;
      }

      const adopted = this.sessions.adoptChat(
        chat,
        resolveChatSettings(this.services, chat.chatSettings),
      );
      this.selectSession(adopted.sessionId);
      if (adopted.recoveredFromPrevious) {
        new Notice(this.t("chat.notice.chatRecoveredFromPrevious"));
      }
    } else {
      this.selectSession(existing.sessionId);
    }

    this.editingMessageIndex = null;
    this.closeHistoryPopover();
    await this.sessions.markViewed(this.session.sessionId);
    await this.savedChatSession.refresh();
    this.render(animateFork && this.session.chatId === id);
  }

  private chatStatus(chatId: string): ChatSessionStatus {
    const summary = this.savedChatSession.savedChats.find((candidate) => candidate.id === chatId);
    if (summary) return this.sessions.rowStatus(summary);
    const session = this.sessions.getSessionByChatId(chatId);
    return session
      ? this.sessions.rowStatus({ id: chatId, unreadCompletion: session.unreadCompletion })
      : "idle";
  }

  private stopChat(chatId: string): void {
    const session = this.sessions.getSessionByChatId(chatId);
    if (session) this.stopChatSession(session.sessionId);
  }

  private researchTurnsOf(sessionId: string): ResearchTurnMarks {
    let turns = this.researchTurnMarks.get(sessionId);
    if (!turns) {
      turns = { sentTurns: new Set(), sentDecisions: new Map() };
      this.researchTurnMarks.set(sessionId, turns);
    }
    return turns;
  }

  private researchTurnInProgress(sessionId: string): boolean {
    const session = this.sessions.getSession(sessionId);
    return (
      this.researchSubmissions.pending.has(sessionId) ||
      this.sessions.isRunStarting(sessionId) ||
      (session !== undefined && isNonTerminalChatSessionStatus(session.status))
    );
  }

  private clearIdleResearchTurnMarks(sessionId: string): void {
    if (this.researchTurnInProgress(sessionId)) return;
    const turns = this.researchTurnMarks.get(sessionId);
    turns?.sentTurns.clear();
    turns?.sentDecisions.clear();
    if (!this.isSessionDisplayed(sessionId)) this.researchTurnMarks.delete(sessionId);
  }

  private async submitResearchTurn(
    sessionId: string,
    input: ResearchTurnInput,
    label: string,
  ): Promise<void> {
    if (!this.isSessionDisplayed(sessionId) || this.researchTurnInProgress(sessionId)) return;
    this.researchSubmissions.pending.add(sessionId);
    try {
      await this.researchController.submitResearchTurn(input, label);
    } catch (error) {
      new Notice(toUserMessage(error));
    } finally {
      this.researchSubmissions.pending.delete(sessionId);
      this.clearIdleResearchTurnMarks(sessionId);
      for (const view of this.researchSubmissions.views) {
        if (view.isSessionDisplayed(sessionId) && !view.isRunning) view.renderMessages();
      }
    }
  }

  private stopChatSession(sessionId: string): void {
    this.sessions.stop(sessionId);
    if (this.session.sessionId === sessionId) {
      this.composer.setStopping();
    }
  }

  private async startRun(sessionId: string, request: ChatRunRequest): Promise<ChatRunStartResult> {
    const result = await this.sessions.start(sessionId, request);
    if (result.started) {
      await this.savedChatSession.refresh();
      this.renderToolbarActions();
    }
    return result;
  }

  /**
   * Applies a session update: the selected chat re-renders, a background chat
   * only refreshes the chat list and the toolbar indicators.
   */
  private onSessionChange(change: ChatSessionChange): void {
    if (change.kind === "error") {
      new Notice(this.failureMessage(change));
      return;
    }

    if (change.kind === "status") this.clearIdleResearchTurnMarks(change.sessionId);
    if (change.sessionId !== this.session.sessionId) {
      if (change.kind === "status") void this.refreshChatActivity();
      return;
    }

    if (change.kind === "status" && !this.isRunning) {
      this.answerReveal.beginDrain();
      if (this.answerReveal.draining()) this.scheduleActiveMessageRender();
    }
    if (change.kind === "active-message") this.scheduleActiveMessageRender();
    if (change.kind === "answer-text") this.scheduleActiveMessageRender("text");
    if (
      change.kind === "active-message" ||
      change.kind === "answer-text" ||
      change.kind === "metrics" ||
      change.kind === "progress" ||
      change.kind === "messages" ||
      change.kind === "status"
    ) {
      this.runStatus.noteActivity();
      this.runStatus.refresh();
    }
    if (
      change.kind === "active-message" ||
      change.kind === "answer-text" ||
      change.kind === "metrics"
    ) {
      return;
    }
    if (change.kind === "progress") {
      this.syncStageClock(this.session.researchActivity !== null);
      if (this.session.researchActivity) this.scheduleActiveMessageRender();
      return;
    }
    if (change.kind === "answer") {
      this.renderAnswerDetails();
      return;
    }
    if (change.kind === "messages" || change.kind === "sub-agents") {
      if (change.kind === "sub-agents") this.subAgents.select(change.sessionId);
      if (this.messages.at(-1)?.answer) this.answerReveal.beginDrain();
      if (this.answerReveal.draining()) this.scheduleActiveMessageRender();
      else this.renderMessagesAfterFinalizingFrame();
      return;
    }
    this.composer.setFormRunning(this.isRunning);
    this.syncStageClock(this.session.researchActivity !== null);
    this.mcpServers.refresh();
    void this.refreshChatActivity();
  }

  /**
   * Holds one animation frame while a finalizing checkpoint is on screen so the
   * final answer does not replace it in the same frame it appeared.
   */
  private renderMessagesAfterFinalizingFrame(): void {
    const finalizing = this.transcriptEl?.querySelector(".attest-chat__workflow-node--finalizing");
    if (!finalizing || this.finalizingRenderFrame !== null) {
      this.renderMessages();
      return;
    }
    this.finalizingRenderFrame = window.requestAnimationFrame(() => {
      this.finalizingRenderFrame = null;
      this.renderMessages();
    });
  }

  private chatTitleOf(sessionId: string): string {
    const chatId = this.sessions.getSession(sessionId)?.chatId;
    return this.savedChatSession.savedChats.find((summary) => summary.id === chatId)?.title ?? "";
  }

  /** Names the chat when the failure belongs to a session the reader is not viewing. */
  private failureMessage(change: ChatSessionChange): string {
    const message = toUserMessage(change.error);
    if (change.sessionId === this.session.sessionId) return message;
    const title = this.savedChatSession.savedChats.find(
      (summary) => summary.id === change.chatId,
    )?.title;
    return title ? `${title}: ${message}` : message;
  }

  private async refreshChatActivity(): Promise<void> {
    await this.savedChatSession.refresh();
    this.renderToolbarActions();
    if (this.savedChatsPopover.isOpen()) {
      this.savedChatsPopover.render();
    }
  }

  private async saveCurrentChat(sessionId: string = this.session.sessionId): Promise<void> {
    this.sourcesModal?.refreshStatus();
    await this.sessions.save(sessionId);
  }

  private async updateChatModel(
    model: string,
    sessionId: string = this.session.sessionId,
  ): Promise<void> {
    const normalizedModel =
      model.trim() || createDefaultChatSettings(this.services).chatModelProfileId;
    this.sessions.update(sessionId, {
      chatSettings: { ...this.settingsOf(sessionId), chatModelProfileId: normalizedModel },
    });
    const displayed = this.isSessionDisplayed(sessionId);
    if (displayed && this.composer.getModel() !== normalizedModel) {
      this.composer.setModel(normalizedModel);
    }
    if (displayed) this.syncMcpServers();
    await this.saveCurrentChat(sessionId);
    if (!displayed) return;
    this.renderMessages();
    this.composer.updateSubmitAvailability();
  }

  private async updateIndexProfile(indexProfileId: string): Promise<void> {
    const normalizedIndex =
      indexProfileId.trim() || (createDefaultChatSettings(this.services).indexProfileId ?? "");
    this.currentChatSettings = {
      ...this.currentChatSettings,
      indexProfileId: normalizedIndex,
    };
    if (this.composer.getIndexProfileId() !== this.currentChatSettings.indexProfileId) {
      this.composer.setIndexProfileId(this.currentChatSettings.indexProfileId ?? "");
    }
    this.warnAboutLegacyIndexImages(normalizedIndex);
    await this.saveCurrentChat();
  }

  /**
   * Non-blocking notice for an index built before document-image metadata
   * existed. Text search still works, so the question is never blocked.
   */
  private warnAboutLegacyIndexImages(indexProfileId: string): void {
    const profile = this.services
      .getIndexProfiles()
      .find((candidate) => candidate.id === indexProfileId);
    const message = profile?.isIndexed ? legacyIndexImageNotice(profile, this.t) : null;
    if (!message) return;

    const content = (
      this.contentEl.win as Window & { createFragment(): DocumentFragment }
    ).createFragment();
    content.append(`${message}\n`);
    const action = content.createEl("a", {
      text: this.t("chat.notice.openIndexSettings"),
      href: "#",
      cls: "attest-chat__notice-action",
    });
    action.addEventListener("click", (event) => {
      event.preventDefault();
      this.services.openIndexSettings();
      notice.hide();
    });
    const notice = new Notice(content, 12_000);
  }

  private async updateContextMode(contextMode: "include" | "filter"): Promise<void> {
    this.currentChatSettings = {
      ...this.currentChatSettings,
      contextMode,
    };
    await this.saveCurrentChat();
  }

  private async updateSearchMode(searchMode: ResearchSearchMode): Promise<void> {
    this.currentChatSettings = { ...this.currentChatSettings, searchMode };
    await this.saveCurrentChat();
  }

  private async updateResearchDepth(
    sessionId: string,
    researchDepth: ResearchPreset,
  ): Promise<void> {
    if (!this.isSessionDisplayed(sessionId)) return;
    const session = this.sessions.getSession(sessionId);
    if (!session) return;
    this.sessions.update(sessionId, { chatSettings: { ...session.chatSettings, researchDepth } });
    await this.saveCurrentChat(sessionId);
  }

  private async updateThinkingLevel(
    sessionId: string,
    thinkingLevel: ResearchPreset,
  ): Promise<void> {
    if (!this.isSessionDisplayed(sessionId)) return;
    const session = this.sessions.getSession(sessionId);
    if (!session) return;
    this.sessions.update(sessionId, { chatSettings: { ...session.chatSettings, thinkingLevel } });
    await this.saveCurrentChat(sessionId);
  }

  private async updateResearchMode(mode: ResearchMode): Promise<void> {
    const researchMode = availableResearchMode(mode);
    this.currentChatSettings = { ...this.currentChatSettings, researchMode };
    this.composer.updateMcpButton();
    this.composer.updateSubmitAvailability();
    await this.saveCurrentChat();
  }

  /**
   * Stores the plan mode of a research in the settings of the chat that owns its card and saves the
   * chat. A plan awaiting approval is not redrawn, so an open editor stays.
   */
  private async updateResearchPlanMode(
    sessionId: string,
    researchId: string,
    mode: ResearchPlanMode,
  ): Promise<void> {
    this.sessions.update(sessionId, {
      chatSettings: { ...this.settingsOf(sessionId), researchPlanMode: { researchId, mode } },
    });
    const view = researchSectionView(this.settingsOwner(sessionId).deepResearch);
    const awaitsApproval = view.status === "ready" && view.active?.phase === "awaiting-approval";
    if (this.isSessionDisplayed(sessionId) && !awaitsApproval) this.renderMessages();
    await this.saveCurrentChat(sessionId);
  }

  /** Turns one MCP server on or off for the current chat only and saves the chat. */
  async setMcpServerEnabled(serverId: string, enabled: boolean): Promise<void> {
    const { mcpServerOverrides: _previous, ...rest } = this.currentChatSettings;
    const mcpServerOverrides = setChatMcpServerEnabled(
      this.services.getMcpServers(),
      this.currentChatSettings.mcpServerOverrides,
      serverId,
      enabled,
    );
    this.currentChatSettings = mcpServerOverrides ? { ...rest, mcpServerOverrides } : rest;
    this.syncMcpServers();
    await this.saveCurrentChat();
  }

  /** Turns every MCP server whose transport runs on this platform on or off for the current chat in one saved change. */
  async setMcpServersEnabled(enabled: boolean): Promise<void> {
    const profiles = this.services.getMcpServers();
    const { mcpServerOverrides: _previous, ...rest } = this.currentChatSettings;
    let mcpServerOverrides = this.currentChatSettings.mcpServerOverrides;
    for (const profile of profiles) {
      if (!mcpTransportAvailable(profile.transport.kind, Platform.isDesktop)) continue;
      mcpServerOverrides = setChatMcpServerEnabled(
        profiles,
        mcpServerOverrides,
        profile.id,
        enabled,
      );
    }
    this.currentChatSettings = mcpServerOverrides ? { ...rest, mcpServerOverrides } : rest;
    this.syncMcpServers();
    await this.saveCurrentChat();
  }

  /** Returns the current chat to the MCP servers enabled by default in settings and saves it. */
  async resetMcpServers(): Promise<void> {
    const { mcpServerOverrides: _previous, ...rest } = this.currentChatSettings;
    this.currentChatSettings = rest;
    this.syncMcpServers();
    await this.saveCurrentChat();
  }

  private chatMcpServers(): ChatMcpServer[] {
    return resolveChatMcpServers(
      this.services.getMcpServers(),
      this.currentChatSettings.mcpServerOverrides,
    );
  }

  /** Names the chat's model when it cannot call tools, so MCP servers are not given to it. */
  private toollessModelName(settings: SavedChatSettings = this.currentChatSettings): string | null {
    const modelId = settings.chatModelProfileId;
    const model = this.services
      .getChatModelProfiles()
      .find((candidate) => candidate.id === modelId);
    return !model || model.toolsEnabled === true ? null : model.name;
  }

  private syncMcpServers(): void {
    this.composer.updateMcpButton();
    this.composer.updateSubmitAvailability();
    this.mcpServers.refresh();
  }

  /** Tells whether a turn of the chat gives its model at least one MCP tool. */
  private mcpToolsOffered(settings: SavedChatSettings): boolean {
    const { mcpLaunchAllowed } = this.services;
    return (
      chatOffersMcpTools(
        resolveChatMcpServers(this.services.getMcpServers(), settings.mcpServerOverrides),
        {
          desktop: Platform.isDesktop,
          ...(mcpLaunchAllowed ? { launchAllowed: mcpLaunchAllowed } : {}),
        },
      ) && this.toollessModelName(settings) === null
    );
  }

  private getSearchMode(): ResearchSearchMode {
    return this.composer.getSearchMode();
  }

  private getSearchUnavailableMessage(): string | null {
    if (this.isSetupRequired) {
      return this.t("chat.status.noChatModel");
    }
    return searchUnavailableMessage(
      {
        chatModelProfileId: this.currentChatSettings.chatModelProfileId,
        indexProfileId: this.currentChatSettings.indexProfileId,
        searchMode: this.getSearchMode(),
        isWebSearchEnabled: this.services.isWebSearchEnabled(),
        mcpToolsOffered: this.mcpToolsOffered(this.currentChatSettings),
      },
      this.t,
    );
  }

  private getContextWindowUsage(): { estimatedTokens: number; limitTokens: number } | null {
    return contextWindowUsage({
      question: this.composer.getQuestionInput().trim(),
      messages: this.messages,
      limitTokens: this.getContextLimitTokens(),
      reservedOutputTokens: this.getReservedOutputTokens(),
    });
  }

  private imageRefusal(model: string, mode: ResearchMode | undefined): string | null {
    return imageRefusal(this.services.getChatModelProfiles(), model, mode, this.t);
  }

  private getContextLimitTokens(sessionId?: string): number | undefined {
    return this.getCurrentChatModelProfile(sessionId)?.contextLength;
  }

  private getReservedOutputTokens(sessionId?: string): number | undefined {
    return this.getCurrentChatModelProfile(sessionId)?.maxTokens;
  }

  private getCurrentChatModelProfile(sessionId?: string): ChatModelSelectOption | undefined {
    const chatModelProfileId =
      sessionId === undefined
        ? this.currentChatSettings.chatModelProfileId
        : this.settingsOf(sessionId).chatModelProfileId;
    return this.services
      .getChatModelProfiles()
      .find((profile) => profile.id === chatModelProfileId);
  }

  private getCurrentChatModelLabel(sessionId?: string): string {
    return chatModelProfileLabel(
      this.services.getChatModelProfiles(),
      sessionId === undefined
        ? this.currentChatSettings.chatModelProfileId
        : this.settingsOf(sessionId).chatModelProfileId,
    );
  }

  private async openCitation(citation: Citation): Promise<void> {
    const mcp = mcpSourceDisplay(citation.source);
    if (mcp && !mcp.href) {
      this.openSourcesModal(
        /^source-\d+:revision-\d+$/u.test(citation.id) ? citation.id : undefined,
      );
      return;
    }
    const target = citationTarget(citation);
    if (isAttachedFilePath(target.target)) return;

    if (target.kind === "web") {
      const url = normalizeExternalUrl(target.target);
      if (!url) return;
      if (this.services.openExternalUrl) {
        await this.services.openExternalUrl(url);
      } else {
        openExternalUrlWithAnchor(url, this.contentEl.ownerDocument);
      }
      return;
    }

    await this.app.workspace.openLinkText(target.target, "", false);
  }

  private async openRetrievedChunk(chunk: RetrievedChunk): Promise<void> {
    await this.openCitation({
      ...formatCitationForChunk(chunk, this.t),
      id: chunk.id,
    });
  }

  private async openToolOutput(item: Extract<ChainItem, { kind: "tool-call" }>): Promise<void> {
    const view = describeToolCall({
      name: item.name,
      label: item.label,
      status: item.status,
      args: item.args,
      resultJson: item.resultJson,
      t: this.t,
    });
    await this.toolOutputViewer.open({
      name: item.name,
      intent: view.intent,
      status: item.status,
      args: item.args,
      resultJson: item.resultJson,
    });
  }

  private async exportResearch(researchId: string, folder?: string): Promise<{ path: string }> {
    const view = researchSectionView(this.session.deepResearch);
    const report = finishedResearchReport(view, this.messages, researchId);
    const chatId = this.session.chatId;
    if (!report || !chatId || !this.services.exportResearchReport) {
      throw new Error(this.t("chat.deepResearch.ended"));
    }
    const title =
      view.status === "ready"
        ? (view.history.find((entry) => entry.researchId === researchId)?.question ?? "")
        : "";
    const artifacts = researchReportMessage(this.messages, researchId)?.answer?.artifacts;
    return this.services.exportResearchReport(
      report,
      {
        chatId,
        researchId,
        title,
        registry: this.sourceRegistry,
        ...(artifacts ? { artifacts } : {}),
      },
      folder,
    );
  }

  private async saveAnswerToNewNote(answer: ResearchAnswer): Promise<void> {
    await this.answerNoteWriter.saveAnswerToNewNote(answer);
  }

  private async appendAnswerToActiveNote(answer: ResearchAnswer): Promise<void> {
    await this.answerNoteWriter.appendAnswerToActiveNote(answer);
  }
}

function normalizeExternalUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function openExternalUrlWithAnchor(
  url: string,
  ownerDocument: Document = activeDocument,
): boolean {
  const normalizedUrl = normalizeExternalUrl(url);
  if (!normalizedUrl) return false;

  const anchor = ownerDocument.body.createEl("a", {
    href: normalizedUrl,
    attr: { target: "_blank", rel: "noopener noreferrer" },
  });
  anchor.click();
  anchor.remove();
  return true;
}
