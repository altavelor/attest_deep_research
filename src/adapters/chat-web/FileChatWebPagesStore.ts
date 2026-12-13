import type { ChatWebPages, ChatWebPagesStore } from "@application/ports";
import { isSafeChatId } from "@core/chat/savedChat";
import { ConcurrencyLimiter, resolveInsideVaultFolder } from "@shared";
import { FileChatWebPages, type FileChatWebPageOptions } from "./FileChatWebPages";

export interface FileChatWebPagesStoreOptions extends FileChatWebPageOptions {
  root: string;
}

export class FileChatWebPagesStore implements ChatWebPagesStore {
  private readonly chats = new Map<string, FileChatWebPages>();
  private readonly backgroundEmbeddings = new ConcurrencyLimiter(1);
  private disposed = false;

  constructor(private readonly options: FileChatWebPagesStoreOptions) {}

  open(chatId: string): ChatWebPages {
    return this.chat(chatId);
  }

  async delete(chatId: string): Promise<void> {
    if (this.disposed) return;
    await this.chat(chatId).delete();
  }

  dispose(): void {
    this.disposed = true;
    for (const chat of this.chats.values()) chat.close();
  }

  private chat(chatId: string): FileChatWebPages {
    if (!isSafeChatId(chatId)) throw new Error("Invalid chat ID.");
    let chat = this.chats.get(chatId);
    if (!chat) {
      const folder = resolveInsideVaultFolder(this.options.root, chatId);
      chat = new FileChatWebPages(this.options, folder, this.backgroundEmbeddings);
      if (this.disposed) chat.close();
      this.chats.set(chatId, chat);
    }
    return chat;
  }
}
