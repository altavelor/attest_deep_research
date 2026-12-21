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
  private readonly copyTargets = new Set<string>();
  private readonly backgroundEmbeddings = new ConcurrencyLimiter(1);
  private readonly total: ChatWebTotalQuota;
  private disposed = false;

  constructor(private readonly options: FileChatWebPagesStoreOptions) {
    this.total = new ChatWebTotalQuota({
      fileSystem: options.fileSystem,
      root: options.root,
      limits: options.limits,
      chat: (chatId) => this.chat(chatId),
      isCopyTarget: (chatId) => this.copyTargets.has(chatId),
      disposed: () => this.disposed,
      onWarning: options.onWarning,
    });
  }

  open(chatId: string): ChatWebPages {
    return this.chat(chatId);
  }

  async copy(fromChatId: string, toChatId: string): Promise<void> {
    if (!isSafeChatId(fromChatId) || !isSafeChatId(toChatId)) throw new Error("Invalid chat ID.");
    if (fromChatId === toChatId) throw new Error("Cannot copy chat web pages to the same chat.");
    if (this.copyTargets.has(toChatId))
      throw new Error("Chat web page destination already exists.");

    const { fileSystem, root } = this.options;
    const target = resolveInsideVaultFolder(root, toChatId);
    this.copyTargets.add(toChatId);
    try {
      if (await fileSystem.exists(target))
        throw new Error("Chat web page destination already exists.");
      await this.copyToNewFolder(fromChatId, toChatId, target);
    } finally {
      this.copyTargets.delete(toChatId);
    }
  }

  async delete(chatId: string): Promise<void> {
    if (this.disposed) return;
    await this.chat(chatId).delete();
  }

  totalSize(): Promise<number> {
    return this.total.size();
  }

  dispose(): void {
    this.disposed = true;
    for (const chat of this.chats.values()) chat.close();
    this.retained.clear();
  }

  private async copyToNewFolder(
    fromChatId: string,
    toChatId: string,
    target: string,
  ): Promise<void> {
    const { fileSystem, onWarning } = this.options;
    try {
      const bytes = await this.chat(fromChatId).copyFilesTo(target);
      if (bytes > 0) await this.total.written(toChatId, bytes);
    } catch (error) {
      try {
        if (await fileSystem.exists(target)) {
          await fileSystem.removeFolder(target, { recursive: true });
        }
      } catch (cleanupError) {
        onWarning(cleanupError);
      }
      throw error;
    }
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
        (bytes) => this.total.written(chatId, bytes),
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
