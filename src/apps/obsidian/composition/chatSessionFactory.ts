import { ChatDocumentSubAgentRepository } from "@adapters/filesystem/sub-agent/ChatDocumentSubAgentRepository";
import {
  ChatSessionManager,
  type ChatRunDepth,
  type ChatSessionEnvironment,
} from "@application/use-cases/chat";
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
import {
  buildMcpOffer,
  mcpPageSources,
  mcpTurnSources,
  resolveChatMcpServers,
  type McpLaunchCheck,
  type McpServerProfile,
} from "@core/mcp";

export interface ChatTurnMcpOptions {
  indexOptional: boolean;
  mcpSources?: { embed: boolean };
}

export interface ChatSessionFactoryOptions {
  repository: ChatRepository;
  createResearchService: (
    chatModelProfileId: string | undefined,
    indexProfileId: string | undefined,
    searchMode: ResearchSearchMode | undefined,
    chatId: string | null,
    stop: AbortSignal,
    depth: ChatRunDepth,
    options: ChatTurnMcpOptions,
  ) => ResearchService | Promise<ResearchService>;
  mcp: {
    profiles: () => readonly McpServerProfile[];
    desktop: boolean;
    launchAllowed?: McpLaunchCheck;
  };
  persistDiagnostics: () => boolean;
  isDebugCapture: () => boolean;
  logError: (error: unknown) => void;
  webPages?: ChatWebPagesStore;
  createMcpTurnToolset?: ChatSessionEnvironment["createMcpTurnToolset"];
  chatImages?: ChatImageStore;
  chatFiles?: ChatFilesLifecycle;
}

let runSequence = 0;

/**
 * Tells whether a turn may start without a built index because it offers the model MCP tools, and
 * whether the servers it offers include a source of text for the chat's pages.
 */
export function turnMcpOptions(
  mcp: ChatSessionFactoryOptions["mcp"],
  settings: SavedChatSettings,
): ChatTurnMcpOptions {
  const servers = resolveChatMcpServers(mcp.profiles(), settings.mcpServerOverrides);
  const offer = buildMcpOffer(servers, {
    desktop: mcp.desktop,
    ...(mcp.launchAllowed ? { launchAllowed: mcp.launchAllowed } : {}),
  });
  const mcpSources = mcpPageSources(mcpTurnSources(offer, servers));
  return { indexOptional: offer.tools.length > 0, ...(mcpSources ? { mcpSources } : {}) };
}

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
          turnMcpOptions(options.mcp, settings),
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
