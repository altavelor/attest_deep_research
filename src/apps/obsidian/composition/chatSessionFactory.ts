import { ChatDocumentSubAgentRepository } from "@adapters/filesystem/sub-agent/ChatDocumentSubAgentRepository";
import { ChatSessionManager, type ChatSessionEnvironment } from "@application/use-cases/chat";
import type { ChatPageCaches, ChatRepository } from "@application/ports";
import { createSubAgentSessionManager } from "@application/use-cases/sub-agent";
import { redactSensitiveText, scheduleTimeout } from "@shared";
import type { ResearchService, ResearchSearchMode } from "@application/use-cases/research";
import type { SavedChatSettings } from "@core/chat/savedChat";
import { selectConversationRegistryPromptView } from "@core/chat/sourceRegistry";

export interface ChatSessionFactoryOptions {
  repository: ChatRepository;
  createResearchService: (
    chatModelProfileId?: string,
    indexProfileId?: string,
    searchMode?: ResearchSearchMode,
  ) => ResearchService;
  persistDiagnostics: () => boolean;
  isDebugCapture: () => boolean;
  logError: (error: unknown) => void;
  createPageCaches?: () => ChatPageCaches;
  createMcpTurnToolset?: ChatSessionEnvironment["createMcpTurnToolset"];
}

let runSequence = 0;

function createRunId(): string {
  runSequence += 1;
  return `${Date.now().toString(36)}-${runSequence.toString(36)}`;
}

/** Builds the plugin-owned chat session manager and its platform-neutral environment. */
export function createChatSessionManager(options: ChatSessionFactoryOptions): ChatSessionManager {
  return new ChatSessionManager({
    repository: options.repository,
    persistDiagnostics: options.persistDiagnostics,
    environment: {
      createResearchService: (settings: SavedChatSettings) =>
        options.createResearchService(
          settings.chatModelProfileId,
          settings.indexProfileId,
          settings.searchMode,
        ),
      now: () => new Date(),
      createRunId,
      buildRegistryPromptView: (registry, question) =>
        selectConversationRegistryPromptView(registry, question),
      logError: options.logError,
      ...(options.createPageCaches ? { createPageCaches: options.createPageCaches } : {}),
      scheduleTimeout,
      createSubAgentSessionManager,
      ...(options.createMcpTurnToolset
        ? { createMcpTurnToolset: options.createMcpTurnToolset }
        : {}),
      subAgentServices: {
        repository: new ChatDocumentSubAgentRepository(options.repository),
        redact: redactSensitiveText,
        isDebugCapture: options.isDebugCapture,
        monotonicNow: () => performance.now(),
      },
    },
  });
}
