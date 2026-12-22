import type { ChatImageOwner, ChatImageStore, FileSystemPort } from "@application/ports";
import type { ImageWireType } from "@core/agent";
import { isSafeChatId } from "@core/chat/savedChat";
import { isChatImageId, sniffImageFormat } from "@core/media";
import { resolveInsideVaultFolder } from "@shared";

export const CHAT_IMAGES_ROOT = ".attest/chat-images";
export const CHAT_IMAGES_PENDING_ROOT = ".attest/chat-images-pending";
export const CHAT_IMAGES_QUOTA_BYTES = 50 * 1024 * 1024;

const MAX_CHAT_ID_CHARS = 128;

const EXTENSIONS: Readonly<Record<ImageWireType, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const TYPES_BY_EXTENSION = new Map<string, ImageWireType>(
  Object.entries(EXTENSIONS).map(([type, extension]) => [extension, type as ImageWireType]),
);
const FILE_NAME = /^([A-Za-z0-9_-]{1,64})\.(jpg|png|webp)$/;

export interface FileChatImageStoreOptions {
  fileSystem: FileSystemPort;
  root?: string;
  pendingRoot?: string;
  quotaBytes?: number;
  onWarning?: (error: unknown) => void;
}

function isSafeFolderName(value: string): boolean {
  return isChatImageId(value);
}

/**
 * Stores the pictures of a chat's answers as files under one folder per chat, and those of a chat
 * that has no id yet under one folder per session in a separate root. Every name that reaches a
 * path is checked against a strict pattern, a chat's folder is limited in size, and operations run
 * one at a time so the limit holds under concurrent saves.
 */
export class FileChatImageStore implements ChatImageStore {
  private readonly root: string;
  private readonly pendingRoot: string;
  private readonly quotaBytes: number;
  private readonly redirects = new Map<string, string>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: FileChatImageStoreOptions) {
    this.root = options.root ?? CHAT_IMAGES_ROOT;
    this.pendingRoot = options.pendingRoot ?? CHAT_IMAGES_PENDING_ROOT;
    this.quotaBytes = options.quotaBytes ?? CHAT_IMAGES_QUOTA_BYTES;
  }

  save(
    owner: ChatImageOwner,
    id: string,
    bytes: Uint8Array,
    mimeType: ImageWireType,
  ): Promise<boolean> {
    return this.serial(async () => {
      const folder = this.folderOf(owner);
      const extension = EXTENSIONS[mimeType];
      if (!folder || !isChatImageId(id) || !extension || bytes.byteLength === 0) return false;
      if (sniffImageFormat(bytes) !== formatOf(mimeType)) return false;
      if ((await this.measure(folder)) + bytes.byteLength > this.quotaBytes) return false;
      try {
        await this.options.fileSystem.writeBinary(`${folder}/${id}.${extension}`, bytes);
        return true;
      } catch (error) {
        this.options.onWarning?.(error);
        return false;
      }
    });
  }

  read(
    owner: ChatImageOwner,
    id: string,
  ): Promise<{ bytes: Uint8Array; mimeType: ImageWireType } | undefined> {
    return this.serial(async () => {
      if (!isChatImageId(id)) return undefined;
      for (const folder of this.readFolders(owner)) {
        for (const [extension, mimeType] of TYPES_BY_EXTENSION) {
          const found = await this.readFile(`${folder}/${id}.${extension}`, mimeType);
          if (found) return found;
        }
      }
      return undefined;
    });
  }

  adopt(sessionId: string, chatId: string): Promise<void> {
    return this.serial(async () => {
      const from = this.folderOf({ kind: "pending", sessionId });
      const to = this.folderOf({ kind: "chat", id: chatId });
      if (!from || !to) throw new Error("Invalid chat image owner.");
      this.redirects.set(sessionId, chatId);
      const { fileSystem } = this.options;
      if (!(await fileSystem.exists(from))) return;
      const entries = await fileSystem.list(from);
      await fileSystem.createFolder(to);
      for (const entry of entries) {
        if (entry.kind !== "file" || !FILE_NAME.test(entry.name)) continue;
        await fileSystem.rename(entry.path, `${to}/${entry.name}`);
      }
      await fileSystem.removeFolder(from, { recursive: true });
    });
  }

  delete(owner: ChatImageOwner): Promise<void> {
    return this.serial(async () => {
      const folder = this.folderOf(owner);
      if (!folder) throw new Error("Invalid chat image owner.");
      const folders = [folder];
      if (owner.kind === "chat") {
        for (const [sessionId, chatId] of this.redirects) {
          const pending = chatId === owner.id && this.folderOf({ kind: "pending", sessionId });
          if (pending) folders.push(pending);
        }
      } else {
        this.redirects.delete(owner.sessionId);
      }
      for (const target of folders) await this.removeFolder(target);
    });
  }

  size(owner: ChatImageOwner): Promise<number> {
    return this.serial(async () => {
      const folder = this.folderOf(owner);
      return folder ? this.measure(folder) : 0;
    });
  }

  /** Removes every pending folder, which no session of a new plugin load can own. */
  sweepPending(): Promise<void> {
    return this.serial(async () => {
      const { fileSystem } = this.options;
      if (!(await fileSystem.exists(this.pendingRoot))) return;
      for (const entry of await fileSystem.list(this.pendingRoot)) {
        if (entry.kind === "folder" && isSafeFolderName(entry.name)) {
          await this.removeFolder(entry.path);
        }
      }
      this.redirects.clear();
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private folderOf(owner: ChatImageOwner): string | undefined {
    if (owner.kind === "chat") {
      return isSafeChatId(owner.id) && owner.id.length <= MAX_CHAT_ID_CHARS
        ? resolveInsideVaultFolder(this.root, owner.id)
        : undefined;
    }
    return isSafeFolderName(owner.sessionId)
      ? resolveInsideVaultFolder(this.pendingRoot, owner.sessionId)
      : undefined;
  }

  private readFolders(owner: ChatImageOwner): string[] {
    const folders: Array<string | undefined> = [];
    if (owner.kind === "chat") {
      folders.push(this.folderOf(owner));
      for (const [sessionId, chatId] of this.redirects) {
        if (chatId === owner.id) folders.push(this.folderOf({ kind: "pending", sessionId }));
      }
    } else {
      const chatId = this.redirects.get(owner.sessionId);
      if (chatId !== undefined) folders.push(this.folderOf({ kind: "chat", id: chatId }));
      folders.push(this.folderOf(owner));
    }
    return folders.filter((folder): folder is string => folder !== undefined);
  }

  private async readFile(
    path: string,
    mimeType: ImageWireType,
  ): Promise<{ bytes: Uint8Array; mimeType: ImageWireType } | undefined> {
    const { fileSystem } = this.options;
    try {
      const stat = await fileSystem.stat(path);
      if (stat?.kind !== "file" || stat.size === 0 || stat.size > this.quotaBytes) return undefined;
      const bytes = await fileSystem.readBinary(path);
      return sniffImageFormat(bytes) === formatOf(mimeType) ? { bytes, mimeType } : undefined;
    } catch {
      return undefined;
    }
  }

  private async measure(folder: string): Promise<number> {
    const { fileSystem } = this.options;
    try {
      if (!(await fileSystem.exists(folder))) return 0;
      let total = 0;
      for (const entry of await fileSystem.list(folder)) {
        if (entry.kind !== "file") continue;
        total += (await fileSystem.stat(entry.path))?.size ?? 0;
      }
      return total;
    } catch (error) {
      this.options.onWarning?.(error);
      return Number.POSITIVE_INFINITY;
    }
  }

  private async removeFolder(folder: string): Promise<void> {
    const { fileSystem } = this.options;
    if (await fileSystem.exists(folder)) await fileSystem.removeFolder(folder, { recursive: true });
  }
}

function formatOf(mimeType: ImageWireType): "jpeg" | "png" | "webp" {
  return mimeType === "image/jpeg" ? "jpeg" : mimeType === "image/png" ? "png" : "webp";
}
