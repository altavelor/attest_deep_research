import type { ChatRepository } from "@application/ports/chat";

export interface DeleteAllChatsResult {
  deleted: number;
  kept: number;
  failed: number;
  pagesKept: number;
}

export interface DeleteAllChatsDeps {
  repository: Pick<ChatRepository, "listChats">;
  orphanedPages: readonly string[];
  deleteWebPages(chatId: string): Promise<boolean>;
  canDeleteChat(chatId: string): boolean;
  deleteChat(chatId: string): Promise<{ pagesKept: boolean }>;
  logError(error: unknown): void;
}

/**
 * Deletes every saved chat one by one and reports how many were removed. A chat that is running
 * or starting is kept, a storage failure on one chat is logged and counted without stopping the
 * others, and saved web pages that could not be removed are counted, including those of chats
 * deleted earlier, which are retried first.
 */
export async function deleteAllChats(deps: DeleteAllChatsDeps): Promise<DeleteAllChatsResult> {
  const result: DeleteAllChatsResult = { deleted: 0, kept: 0, failed: 0, pagesKept: 0 };
  for (const chatId of deps.orphanedPages) {
    if (!(await deps.deleteWebPages(chatId))) result.pagesKept += 1;
  }
  for (const { id } of await deps.repository.listChats()) {
    if (!deps.canDeleteChat(id)) {
      result.kept += 1;
      continue;
    }
    try {
      const outcome = await deps.deleteChat(id);
      result.deleted += 1;
      if (outcome.pagesKept) result.pagesKept += 1;
    } catch (error) {
      deps.logError(error);
      result.failed += 1;
    }
  }
  return result;
}
