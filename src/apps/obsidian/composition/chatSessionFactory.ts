import { ChatDocumentSubAgentRepository } from "@adapters/filesystem/sub-agent/ChatDocumentSubAgentRepository";
import {
  ChatSessionManager,
  type ChatRunDepth,
  type ChatSessionEnvironment,
} from "@application/use-cases/chat";
import type { ChatRepository, ChatWebPagesStore } from "@application/ports";
import { createSubAgentSessionManager } from "@application/use-cases/sub-agent";
import { redactSensitiveText, scheduleTimeout } from "@shared";
import type { ResearchService, ResearchSearchMode } from "@application/use-cases/research";
import type { SavedChatSettings } from "@core/chat/savedChat";
import { selectConversationRegistryPromptView } from "@core/chat/sourceRegistry";
import {
  chatOffersMcpTools,
  mcpAvailableInMode,
  resolveChatMcpServers,
  type McpLaunchCheck,
  type McpServerProfile,
} from "@core/mcp";

export interface ChatSessionFactoryOptions {
  repository: ChatRepository;
  createResearchService: (
    chatModelProfileId: string | undefined,
    indexProfileId: string | undefined,
    searchMode: ResearchSearchMode | undefined,
    chatId: string | null,
    stop: AbortSignal,
    depth: ChatRunDepth,
    options: { indexOptional: boolean },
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
}

let runSequence = 0;

/** Tells whether a turn may start without a built index because it offers the model MCP tools. */
function turnIndexOptional(
  mcp: ChatSessionFactoryOptions["mcp"],
  settings: SavedChatSettings,
  depth: ChatRunDepth,
): boolean {
  return (
    mcpAvailableInMode(depth.mode) &&
    mcpAvailableInMode(settings.researchMode ?? "instant") &&
    chatOffersMcpTools(resolveChatMcpServers(mcp.profiles(), settings.mcpServerOverrides), {
      desktop: mcp.desktop,
      ...(mcp.launchAllowed ? { launchAllowed: mcp.launchAllowed } : {}),
    })
  );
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
          { indexOptional: turnIndexOptional(options.mcp, settings, depth) },
        ),
      now: () => new Date(),
      createRunId,
      buildRegistryPromptView: (registry, question) =>
        selectConversationRegistryPromptView(registry, question),
      logError: options.logError,
      ...(options.webPages ? { webPages: options.webPages } : {}),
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
