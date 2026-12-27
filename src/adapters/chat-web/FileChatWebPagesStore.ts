import {
  ChatWebCopyDestinationExistsError,
  type ChatWebPages,
  type ChatWebPagesStore,
} from "@application/ports";
import { isSafeChatId } from "@core/chat/savedChat";
import { ConcurrencyLimiter, resolveInsideVaultFolder } from "@shared";
import type { ChatWebTransactionQueue } from "./ChatWebFileTransaction";
import { ChatWebTotalQuota } from "./ChatWebTotalQuota";
import { FileChatWebPages, type FileChatWebPageOptions } from "./FileChatWebPages";

export interface FileChatWebPagesStoreOptions extends FileChatWebPageOptions {
  root: string;
  limits: FileChatWebPageOptions["limits"] & { readonly totalBytes: number };
  loadCitations?: (chatId: string) => Promise<readonly string[]>;
  retainedChatCaches?: number;
}

interface ChatPath {
  queue: ChatWebTransactionQueue;
  handles: Map<string, FileChatWebPages>;
  retiring: Set<FileChatWebPages>;
}

interface ChatCopy {
  files: Promise<number>;
  settled: Promise<void>;
}

export class FileChatWebPagesStore implements ChatWebPagesStore {
  private readonly paths = new Map<string, ChatPath>();
  private readonly retained = new Set<FileChatWebPages>();
  private readonly copyTargets = new Map<string, ChatCopy>();
  private readonly copyingFolders = new Set<string>();
  private readonly backgroundEmbeddings = new ConcurrencyLimiter(1);
  private readonly total: ChatWebTotalQuota;
  private readonly lifetime = new AbortController();
  private disposing?: Promise<void>;

  constructor(private readonly options: FileChatWebPagesStoreOptions) {
    this.total = new ChatWebTotalQuota({
      fileSystem: options.fileSystem,
      root: options.root,
      limits: options.limits,
      chat: (chatId) => this.chat(chatId),
      isCopyTarget: (chatId) => this.isCopyTarget(chatId.toLowerCase()),
      isCopyingFolder: (chatId) => this.copyingFolders.has(chatId.toLowerCase()),
      disposed: () => this.lifetime.signal.aborted,
      onWarning: options.onWarning,
    });
  }

  open(chatId: string): ChatWebPages {
    return this.chat(chatId);
  }

  async copy(
    fromChatId: string,
    toChatId: string,
    options?: { deferQuota: boolean },
  ): Promise<{ created: boolean; enforceQuota?: () => Promise<void> }> {
    if (!isSafeChatId(fromChatId) || !isSafeChatId(toChatId)) throw new Error("Invalid chat ID.");
    if (fromChatId === toChatId) {
      throw new ChatWebCopyDestinationExistsError("Cannot copy chat web pages to the same chat.");
    }
    this.lifetime.signal.throwIfAborted();
    const key = toChatId.toLowerCase();
    if (this.isCopyTarget(key)) throw new ChatWebCopyDestinationExistsError();

    const target = resolveInsideVaultFolder(this.options.root, toChatId);
    const path = this.path(key);
    let created = false;
    const files = this.chat(fromChatId)
      .copyFilesTo(target, this.chat(toChatId), {
        creating: () => {
          created = true;
          this.copyingFolders.add(key);
        },
        invalidate: () => this.invalidateHandles(path),
        signal: this.lifetime.signal,
      })
      .then(
        (bytes) => {
          if (!options?.deferQuota) this.copyingFolders.delete(key);
          return bytes;
        },
        (error: unknown) => {
          this.copyingFolders.delete(key);
          throw error;
        },
      );
    const settled = files
      .then(async (bytes) => {
        if (!options?.deferQuota && bytes > 0)
          await this.total.written(toChatId, bytes, fromChatId);
      })
      .finally(() => this.copyTargets.delete(key));
    this.copyTargets.set(key, { files, settled });
    await settled;
    const bytes = await files;
    return {
      created,
      ...(options?.deferQuota && created
        ? {
            enforceQuota: async () => {
              this.copyingFolders.delete(key);
              if (bytes > 0) await this.total.written(toChatId, bytes, fromChatId);
            },
          }
        : {}),
    };
  }

  async delete(chatId: string): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    const handle = this.chat(chatId);
    const key = chatId.toLowerCase();
    const path = this.path(key);
    path.handles.delete(chatId);
    path.retiring.add(handle);
    this.retained.delete(handle);
    try {
      await handle.delete(this.copyTargets.get(key)?.settled, () => this.invalidateHandles(path));
    } finally {
      this.copyingFolders.delete(key);
      path.retiring.delete(handle);
    }
  }

  async totalSize(): Promise<number> {
    await Promise.allSettled(Array.from(this.copyTargets.values(), ({ files }) => files));
    return this.total.size();
  }

  dispose(): Promise<void> {
    return (this.disposing ??= this.stop());
  }

  private async stop(): Promise<void> {
    this.lifetime.abort();
    for (const { handles } of this.paths.values()) {
      for (const chat of handles.values()) chat.close();
    }
    this.retained.clear();
    await Promise.allSettled([
      ...Array.from(this.paths.values(), ({ queue }) => queue.pending),
      ...Array.from(this.copyTargets.values(), ({ settled }) => settled),
    ]);
  }

  private isCopyTarget(key: string): boolean {
    return this.copyTargets.has(key) || this.copyingFolders.has(key);
  }

  private chat(chatId: string): FileChatWebPages {
    if (!isSafeChatId(chatId)) throw new Error("Invalid chat ID.");
    const { handles, queue } = this.path(chatId.toLowerCase());
    let chat = handles.get(chatId);
    if (!chat) {
      const folder = resolveInsideVaultFolder(this.options.root, chatId);
      const loadCitations = this.options.loadCitations?.bind(undefined, chatId);
      const handle = new FileChatWebPages(
        this.options,
        folder,
        this.backgroundEmbeddings,
        queue,
        loadCitations,
        () => this.retain(handle),
        (bytes) => this.total.written(chatId, bytes),
      );
      chat = handle;
      if (this.lifetime.signal.aborted) chat.close();
      handles.set(chatId, chat);
    }
    return chat;
  }

  private path(key: string): ChatPath {
    let path = this.paths.get(key);
    if (!path) {
      path = { queue: { pending: Promise.resolve() }, handles: new Map(), retiring: new Set() };
      this.paths.set(key, path);
    }
    return path;
  }

  private invalidateHandles(path: ChatPath): void {
    for (const handle of path.handles.values()) handle.invalidateStorage();
    for (const handle of path.retiring) handle.invalidateStorage();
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
