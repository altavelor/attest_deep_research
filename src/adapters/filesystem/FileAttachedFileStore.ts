import type { AttachedFileStore, ChatImageOwner, FileSystemPort } from "@application/ports";
import {
  isAttachedFileId,
  MAX_DISK_FILE_BYTES,
  safeAttachedName,
  type AttachedFileRef,
} from "@core/chat/attachedFile";
import { ChatOwnerFolders } from "./chatOwnerFolders";

export const CHAT_FILES_ROOT = ".attest/chat-files";
export const CHAT_FILES_PENDING_ROOT = ".attest/chat-files-pending";
export const CHAT_FILES_QUOTA_BYTES = 100 * 1024 * 1024;

const FILE_NAME = /^([A-Za-z0-9_-]{1,64})\.(bin|json)$/;
const MAX_SIDECAR_BYTES = 2_048;

export interface FileAttachedFileStoreOptions {
  fileSystem: FileSystemPort;
  root?: string;
  pendingRoot?: string;
  quotaBytes?: number;
  maxFileBytes?: number;
  onWarning?: (error: unknown) => void;
}

/**
 * Stores each file a user added from disk as `<id>.bin` with its sanitized name in `<id>.json`,
 * so a name never forms a path. Both files are untrusted when read back: a file over the size
 * limit is refused before its bytes are read, and a name that is not already safe is refused.
 */
export class FileAttachedFileStore implements AttachedFileStore {
  private readonly quotaBytes: number;
  private readonly maxFileBytes: number;
  private readonly folders: ChatOwnerFolders;

  constructor(private readonly options: FileAttachedFileStoreOptions) {
    this.quotaBytes = options.quotaBytes ?? CHAT_FILES_QUOTA_BYTES;
    this.maxFileBytes = options.maxFileBytes ?? MAX_DISK_FILE_BYTES;
    this.folders = new ChatOwnerFolders({
      fileSystem: options.fileSystem,
      root: options.root ?? CHAT_FILES_ROOT,
      pendingRoot: options.pendingRoot ?? CHAT_FILES_PENDING_ROOT,
      quotaBytes: this.quotaBytes,
      fileName: FILE_NAME,
      countsToQuota: (name) => name.endsWith(".bin"),
      maxCopyFileBytes: (name) => (name.endsWith(".bin") ? this.maxFileBytes : MAX_SIDECAR_BYTES),
      invalidOwner: "Invalid attached file owner.",
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    });
  }

  save(owner: ChatImageOwner, id: string, name: string, bytes: Uint8Array): Promise<boolean> {
    return this.folders.serial(async () => {
      const folder = this.folders.writeFolder(owner);
      if (!folder || !isAttachedFileId(id) || safeAttachedName(name) !== name) return false;
      if (bytes.byteLength > this.maxFileBytes) return false;
      const used = await this.folders.usedBytes(this.folders.readFolders(owner));
      if (used + bytes.byteLength > this.quotaBytes) return false;
      const { fileSystem } = this.options;
      try {
        await fileSystem.writeBinary(`${folder}/${id}.bin`, bytes);
        await fileSystem.writeText(`${folder}/${id}.json`, JSON.stringify({ name }));
        return true;
      } catch (error) {
        this.options.onWarning?.(error);
        await fileSystem.removeReplaceable(`${folder}/${id}.bin`).catch(() => undefined);
        return false;
      }
    });
  }

  read(
    owner: ChatImageOwner,
    id: string,
  ): Promise<{ name: string; bytes: Uint8Array; savedAt: number } | undefined> {
    return this.folders.serial(async () => {
      if (!isAttachedFileId(id)) return undefined;
      const folders = this.folders.readFolders(owner);
      const name = await this.nameOf(folders, id);
      const found = name === undefined ? undefined : await this.binaryOf(folders, id);
      if (name === undefined || !found) return undefined;
      try {
        const bytes = await this.options.fileSystem.readBinary(found.path);
        return bytes.byteLength > this.maxFileBytes
          ? undefined
          : { name, bytes, savedAt: found.modifiedTime };
      } catch (error) {
        this.options.onWarning?.(error);
        return undefined;
      }
    });
  }

  list(owner: ChatImageOwner): Promise<AttachedFileRef[]> {
    return this.folders.serial(async () => {
      const folders = this.folders.readFolders(owner);
      const refs: AttachedFileRef[] = [];
      for (const id of await this.idsIn(folders)) {
        const name = await this.nameOf(folders, id);
        const found = name === undefined ? undefined : await this.binaryOf(folders, id);
        if (name !== undefined && found) refs.push({ id, name, bytes: found.size });
      }
      return refs;
    });
  }

  remove(owner: ChatImageOwner, id: string): Promise<void> {
    return this.folders.serial(async () => {
      if (!isAttachedFileId(id)) return;
      for (const folder of this.folders.readFolders(owner)) {
        await this.options.fileSystem.removeReplaceable(`${folder}/${id}.json`);
        await this.options.fileSystem.removeReplaceable(`${folder}/${id}.bin`);
      }
    });
  }

  adopt(sessionId: string, chatId: string): Promise<void> {
    return this.folders.adopt(sessionId, chatId);
  }

  copy(owner: ChatImageOwner, chatId: string): Promise<() => Promise<void>> {
    return this.folders.copy(owner, chatId);
  }

  delete(owner: ChatImageOwner): Promise<void> {
    return this.folders.delete(owner);
  }

  sweepPending(after?: Promise<unknown>): Promise<void> {
    return this.folders.sweepPending(after);
  }

  private async idsIn(folders: readonly string[]): Promise<string[]> {
    const ids = new Set<string>();
    const { fileSystem } = this.options;
    for (const folder of folders) {
      try {
        if (!(await fileSystem.exists(folder))) continue;
        for (const entry of await fileSystem.list(folder)) {
          const match = entry.kind === "file" ? FILE_NAME.exec(entry.name) : null;
          if (match?.[2] === "json") ids.add(match[1]);
        }
      } catch (error) {
        this.options.onWarning?.(error);
      }
    }
    return [...ids].sort();
  }

  private async nameOf(folders: readonly string[], id: string): Promise<string | undefined> {
    const { fileSystem } = this.options;
    for (const folder of folders) {
      const path = `${folder}/${id}.json`;
      try {
        const stat = await fileSystem.stat(path);
        if (stat?.kind !== "file" || stat.size > MAX_SIDECAR_BYTES) continue;
        const stored: unknown = JSON.parse(await fileSystem.readText(path));
        const name = (stored as { name?: unknown } | null)?.name;
        if (typeof name === "string" && safeAttachedName(name) === name) return name;
      } catch (error) {
        this.options.onWarning?.(error);
      }
    }
    return undefined;
  }

  private async binaryOf(
    folders: readonly string[],
    id: string,
  ): Promise<{ path: string; size: number; modifiedTime: number } | undefined> {
    for (const folder of folders) {
      const path = `${folder}/${id}.bin`;
      try {
        const stat = await this.options.fileSystem.stat(path);
        if (stat?.kind !== "file" || stat.size > this.maxFileBytes) continue;
        return { path, size: stat.size, modifiedTime: stat.modifiedTime };
      } catch (error) {
        this.options.onWarning?.(error);
      }
    }
    return undefined;
  }
}
