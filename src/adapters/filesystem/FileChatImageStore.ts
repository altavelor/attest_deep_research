import type { ChatImageOwner, ChatImageStore, FileSystemPort } from "@application/ports";
import type { ImageWireType } from "@core/agent";
import { isChatImageId, sniffImageFormat } from "@core/media";
import { ChatOwnerFolders } from "./chatOwnerFolders";

export const CHAT_IMAGES_ROOT = ".attest/chat-images";
export const CHAT_IMAGES_PENDING_ROOT = ".attest/chat-images-pending";
export const CHAT_IMAGES_QUOTA_BYTES = 50 * 1024 * 1024;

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

/**
 * Stores the pictures of a chat's answers as files under one folder per chat, and those of a chat
 * that has no id yet under one folder per session. A chat's folder is limited in size.
 */
export class FileChatImageStore implements ChatImageStore {
  private readonly quotaBytes: number;
  private readonly folders: ChatOwnerFolders;

  constructor(private readonly options: FileChatImageStoreOptions) {
    this.quotaBytes = options.quotaBytes ?? CHAT_IMAGES_QUOTA_BYTES;
    this.folders = new ChatOwnerFolders({
      fileSystem: options.fileSystem,
      root: options.root ?? CHAT_IMAGES_ROOT,
      pendingRoot: options.pendingRoot ?? CHAT_IMAGES_PENDING_ROOT,
      quotaBytes: this.quotaBytes,
      fileName: FILE_NAME,
      countsToQuota: () => true,
      maxCopyFileBytes: () => this.quotaBytes,
      invalidOwner: "Invalid chat image owner.",
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    });
  }

  save(
    owner: ChatImageOwner,
    id: string,
    bytes: Uint8Array,
    mimeType: ImageWireType,
  ): Promise<boolean> {
    return this.folders.serial(async () => {
      const folder = this.folders.writeFolder(owner);
      const extension = EXTENSIONS[mimeType];
      if (!folder || !isChatImageId(id) || !extension || bytes.byteLength === 0) return false;
      if (sniffImageFormat(bytes) !== formatOf(mimeType)) return false;
      const used = await this.folders.usedBytes(this.folders.readFolders(owner));
      if (used + bytes.byteLength > this.quotaBytes) return false;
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
    return this.folders.serial(async () => {
      if (!isChatImageId(id)) return undefined;
      for (const folder of this.folders.readFolders(owner)) {
        for (const [extension, mimeType] of TYPES_BY_EXTENSION) {
          const found = await this.readFile(`${folder}/${id}.${extension}`, mimeType);
          if (found) return found;
        }
      }
      return undefined;
    });
  }

  remove(owner: ChatImageOwner, id: string): Promise<void> {
    return this.folders.serial(async () => {
      if (!isChatImageId(id)) return;
      for (const folder of this.folders.readFolders(owner)) {
        for (const extension of TYPES_BY_EXTENSION.keys()) {
          await this.options.fileSystem.removeReplaceable(`${folder}/${id}.${extension}`);
        }
      }
    });
  }

  /** Moves the pictures of a pending session to the chat it was bound to. */
  adopt(sessionId: string, chatId: string): Promise<void> {
    return this.folders.adopt(sessionId, chatId);
  }

  copy(owner: ChatImageOwner, chatId: string): Promise<() => Promise<void>> {
    return this.folders.copy(owner, chatId);
  }

  delete(owner: ChatImageOwner): Promise<void> {
    return this.folders.delete(owner);
  }

  size(owner: ChatImageOwner): Promise<number> {
    return this.folders.serial(async () => {
      const folder = this.folders.folderOf(owner);
      return folder ? this.folders.usedBytes([folder]) : 0;
    });
  }

  sweepPending(after?: Promise<unknown>): Promise<void> {
    return this.folders.sweepPending(after);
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
}

function formatOf(mimeType: ImageWireType): "jpeg" | "png" | "webp" {
  return mimeType === "image/jpeg" ? "jpeg" : mimeType === "image/png" ? "png" : "webp";
}
