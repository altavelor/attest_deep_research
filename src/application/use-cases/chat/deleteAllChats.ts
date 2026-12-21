import type { ChatRepository } from "@application/ports/chat";

export interface DeleteAllChatsResult {
  deleted: number;
  kept: number;
  failed: number;
}

export interface DeleteAllChatsDeps {
  repository: Pick<ChatRepository, "listChats">;
  canDeleteChat(chatId: string): boolean;
  deleteChat(chatId: string): Promise<void>;
  logError(error: unknown): void;
}

/**
 * Deletes every saved chat one by one and reports how many were removed. A chat that is running
 * or starting is kept, and a storage failure on one chat is logged and counted without stopping
 * the others.
 */
export async function deleteAllChats(deps: DeleteAllChatsDeps): Promise<DeleteAllChatsResult> {
  const result: DeleteAllChatsResult = { deleted: 0, kept: 0, failed: 0 };
  for (const { id } of await deps.repository.listChats()) {
    if (!deps.canDeleteChat(id)) {
      result.kept += 1;
      continue;
    }
    try {
      await deps.deleteChat(id);
      result.deleted += 1;
    } catch (error) {
      deps.logError(error);
      result.failed += 1;
    }
  }
  return result;
}
