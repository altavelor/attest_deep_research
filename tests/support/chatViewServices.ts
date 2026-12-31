import { createTranslator } from "@adapters/i18n";
import type { ChatRepository } from "@application/ports";
import type { AttestChatViewServices } from "@apps/obsidian/ui/chat/AttestChatView";
import { createTestSessionManager } from "./chatSessions";

/** Builds chat view services over an in-memory session manager with no MCP servers, no index and no research run. */
export function idleChatViewServices(overrides: Partial<AttestChatViewServices> = {}): {
  services: AttestChatViewServices;
  manager: AttestChatViewServices["sessions"];
  repository: ChatRepository;
} {
  const { manager, repository } = createTestSessionManager();
  const services: AttestChatViewServices = {
    createResearchService: () => {
      throw new Error("The view must not create a research service.");
    },
    isWebSearchEnabled: () => true,
    getChatModel: () => "model",
    getAvailableChatModels: () => ["model"],
    getChatModelProfiles: () => [{ id: "model", name: "Model" }],
    getDefaultChatModelProfileId: () => "model",
    getDefaultIndexProfileId: () => "index",
    getDefaultSearchMode: () => "webOnly",
    getDefaultResearchMode: () => "thinking",
    getMcpServers: () => [],
    checkMcpServer: async () => {},
    openMcpSettings: () => {},
    openSetup: () => {},
    getIndexProfiles: () => [],
    hasUsableIndex: () => true,
    getIndexSearchEmbedderWarning: () => undefined,
    getChatSourcesStatus: () => ({
      web: { kind: "off" },
      vault: { searched: false, indexName: "Index" },
    }),
    openIndexSettings: () => {},
    searchIndex: async () => ({ chunks: [] }),
    sessions: manager,
    listSavedChats: () => repository.listChats(),
    loadSavedChat: (id) => repository.loadChat(id),
    renameSavedChat: async () => {},
    setSavedChatFavorite: async () => {},
    getTranslator: () => createTranslator("en"),
    isDebugMode: () => false,
    shouldIncludeActiveFileContext: () => false,
    ...overrides,
  };
  return { services, manager, repository };
}
