import type { ChatWebPages, ChatWebPagesStore } from "@application/ports";
import { isSafeChatId } from "@core/chat/savedChat";
import { ConcurrencyLimiter, resolveInsideVaultFolder } from "@shared";
import { ChatWebTotalQuota } from "./ChatWebTotalQuota";
import { FileChatWebPages, type FileChatWebPageOptions } from "./FileChatWebPages";

export interface FileChatWebPagesStoreOptions extends FileChatWebPageOptions {
  root: string;
  limits: FileChatWebPageOptions["limits"] & { readonly totalBytes: number };
  loadCitations?: (chatId: string) => Promise<readonly string[]>;
  retainedChatCaches?: number;
}

export class FileChatWebPagesStore implements ChatWebPagesStore {
  private readonly chats = new Map<string, FileChatWebPages>();
  private readonly retained = new Set<FileChatWebPages>();
  private readonly backgroundEmbeddings = new ConcurrencyLimiter(1);
  private readonly total: ChatWebTotalQuota;
  private disposed = false;

  constructor(private readonly options: FileChatWebPagesStoreOptions) {
    this.total = new ChatWebTotalQuota({
      fileSystem: options.fileSystem,
      root: options.root,
      limits: options.limits,
      chat: (chatId) => this.chat(chatId),
      disposed: () => this.disposed,
      onWarning: options.onWarning,
    });
  }

  open(chatId: string): ChatWebPages {
    return this.chat(chatId);
  }

  async delete(chatId: string): Promise<void> {
    if (this.disposed) return;
    await this.chat(chatId).delete();
    await this.total.resized(chatId, 0);
  }

  totalSize(): Promise<number> {
    return this.total.size();
  }

  dispose(): void {
    this.disposed = true;
    for (const chat of this.chats.values()) chat.close();
    this.retained.clear();
  }

  private chat(chatId: string): FileChatWebPages {
    if (!isSafeChatId(chatId)) throw new Error("Invalid chat ID.");
    let chat = this.chats.get(chatId);
    if (!chat) {
      const folder = resolveInsideVaultFolder(this.options.root, chatId);
      const loadCitations = this.options.loadCitations?.bind(undefined, chatId);
      const handle = new FileChatWebPages(
        this.options,
        folder,
        this.backgroundEmbeddings,
        loadCitations,
        () => this.retain(handle),
        {
          written: (bytes) => this.total.written(chatId, bytes),
          resized: (bytes) => this.total.resized(chatId, bytes),
        },
      );
      chat = handle;
      if (this.disposed) chat.close();
      this.chats.set(chatId, chat);
    }
    return chat;
  }

  private retain(chat: FileChatWebPages): void {
    this.retained.delete(chat);
    this.retained.add(chat);
    if (this.retained.size <= (this.options.retainedChatCaches ?? 2)) return;
    const oldest = this.retained.values().next().value;
    if (oldest) {
      this.retained.delete(oldest);
      oldest.releaseCaches(() => !this.retained.has(oldest));
    }
  }
}
