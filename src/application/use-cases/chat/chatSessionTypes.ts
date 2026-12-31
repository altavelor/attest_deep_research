import type { RunMetrics } from "@application/contracts/research";
import type {
  ChatFilesLifecycle,
  ChatImageStore,
  ChatWebPagesStore,
  McpTurnToolset,
} from "@application/ports";
import type { ChatDisplayMessage } from "@core/conversation";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import type { ClarificationReply, ResearchAnswer } from "@core/answer";
import type {
  ConversationSourceRegistry,
  ConversationRegistryPromptView,
} from "@core/chat/sourceRegistry";
import type { SavedChatDeepResearch, SavedChatSettings } from "@core/chat/savedChat";
import type { RunRound } from "@core/chat/runRound";
import type { ChatDiagnosticJournal } from "@core/diagnosticsJournal";
import type {
  ResearchActivity,
  ResearchPreset,
  ResearchTurnInput,
} from "@core/research/deepResearch";
import type { ChatSessionStatus, InterruptionReason } from "@core/chat/chatSession";
import type { ResearchService } from "@application/use-cases/research";
import type { ResearchMode, SubAgentDispatchEntry, SubAgentNoticeEntry } from "@core/research";
import type {
  SubAgentSessionManagerFactory,
  SubAgentSessionRepository,
} from "@application/ports/subAgent";

export interface ChatSessionState {
  sessionId: string;
  chatId: string | null;
  forkedFromChatId?: string;
  forkedAtTimelineSequence?: number;
  status: ChatSessionStatus;
  activeRunId: string | null;
  messages: ChatDisplayMessage[];
  lastAnswer: ResearchAnswer | null;
  sourceRegistry: ConversationSourceRegistry;
  attachedContextPaths: string[];
  chatSettings: SavedChatSettings;
  draft: string;
  progressLabel: string | null;
  researchActivity: ResearchActivity | null;
  runMetrics: RunMetrics | null;
  round: RunRound | null;
  startedAt: string | null;
  completedAt: string | null;
  unreadCompletion: boolean;
  interruptionReason: InterruptionReason | null;
  subAgentDispatches: readonly SubAgentDispatchEntry[];
  subAgentNotices: readonly SubAgentNoticeEntry[];
  timelineSequence: number;
  recoveredFromPrevious: boolean;
  diagnosticJournal: ChatDiagnosticJournal;
  deepResearch?: SavedChatDeepResearch;
}

export type ChatSessionChangeKind =
  | "status"
  | "messages"
  | "active-message"
  | "answer-text"
  | "progress"
  | "metrics"
  | "answer"
  | "error"
  | "sub-agents";

export interface ChatSessionChange {
  sessionId: string;
  chatId: string | null;
  kind: ChatSessionChangeKind;
  error?: unknown;
}

export type ChatSessionListener = (change: ChatSessionChange) => void;

export type ChatSessionViewProbe = () => string | null;

export interface ChatRunRequest {
  question: string;
  chatHistory: ChatDisplayMessage[];
  appendQuestion: boolean;
  contextPaths: string[];
  attachments?: ChatAttachment[];
  activeFilePath?: string;
  includeActiveFile: boolean;
  includeContextDiagnostics: boolean;
  modelLabel: string;
  research?: ResearchTurnInput;
  thinking?: true;
  clarificationReply?: ClarificationReply;
}

export interface ChatSubAgentServices {
  repository: SubAgentSessionRepository;
  redact: (text: string, key?: string) => string;
  isDebugCapture?: () => boolean;
  monotonicNow?: () => number;
}

export interface ChatRunDepth {
  mode: ResearchMode;
  thinkingLevel: ResearchPreset;
}

export interface ChatSessionEnvironment {
  createResearchService(
    settings: SavedChatSettings,
    chatId: string | null,
    stop: AbortSignal,
    depth: ChatRunDepth,
  ): ResearchService | Promise<ResearchService>;
  now(): Date;
  createRunId(): string;
  buildRegistryPromptView?(
    registry: ConversationSourceRegistry,
    question: string,
  ): ConversationRegistryPromptView;
  logError?(error: unknown): void;
  createSubAgentSessionManager?: SubAgentSessionManagerFactory;
  subAgentServices?: ChatSubAgentServices;
  scheduleTimeout?: (callback: () => void, delayMs: number) => { cancel(): void };
  webPages?: ChatWebPagesStore;
  createMcpTurnToolset?(input: {
    chatSessionId: string;
    settings: SavedChatSettings;
  }): McpTurnToolset | undefined;
  chatImages?: ChatImageStore;
  chatFiles?: ChatFilesLifecycle;
}
