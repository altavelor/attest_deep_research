import { ChatDocumentSubAgentRepository } from "@adapters/filesystem/sub-agent/ChatDocumentSubAgentRepository";
import { ChatSessionManager, type ChatRunDepth } from "@application/use-cases/chat";
import type {
  ChatFilesLifecycle,
  ChatImageStore,
  ChatRepository,
  ChatWebPagesStore,
} from "@application/ports";
import { createSubAgentSessionManager } from "@application/use-cases/sub-agent";
import { redactSensitiveText, scheduleTimeout } from "@shared";
import type { ResearchService, ResearchSearchMode } from "@application/use-cases/research";
import type { SavedChatSettings } from "@core/chat/savedChat";
import { selectConversationRegistryPromptView } from "@core/chat/sourceRegistry";

export interface ChatSessionFactoryOptions {
  repository: ChatRepository;
  createResearchService: (
    chatModelProfileId: string | undefined,
    indexProfileId: string | undefined,
    searchMode: ResearchSearchMode | undefined,
    chatId: string | null,
    stop: AbortSignal,
    depth: ChatRunDepth,
  ) => ResearchService | Promise<ResearchService>;
  persistDiagnostics: () => boolean;
  isDebugCapture: () => boolean;
  logError: (error: unknown) => void;
  webPages?: ChatWebPagesStore;
  chatImages?: ChatImageStore;
  chatFiles?: ChatFilesLifecycle;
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
      createResearchService: (settings: SavedChatSettings, chatId: string | null, stop, depth) =>
        options.createResearchService(
          settings.chatModelProfileId,
          settings.indexProfileId,
          settings.searchMode,
          chatId,
          stop,
          depth,
        ),
      now: () => new Date(),
      createRunId,
      buildRegistryPromptView: (registry, question) =>
        selectConversationRegistryPromptView(registry, question),
      logError: options.logError,
      ...(options.webPages ? { webPages: options.webPages } : {}),
      ...(options.chatImages ? { chatImages: options.chatImages } : {}),
      ...(options.chatFiles ? { chatFiles: options.chatFiles } : {}),
      scheduleTimeout,
      createSubAgentSessionManager,
      subAgentServices: {
        repository: new ChatDocumentSubAgentRepository(options.repository),
        redact: redactSensitiveText,
        isDebugCapture: options.isDebugCapture,
        monotonicNow: () => performance.now(),
      },
    },
  });
}
