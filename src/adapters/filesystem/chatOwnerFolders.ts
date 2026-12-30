import type { ChatImageOwner, FileSystemPort } from "@application/ports";
import { isSafeChatId } from "@core/chat/savedChat";
import { resolveInsideVaultFolder } from "@shared";

const MAX_CHAT_ID_CHARS = 128;
const SESSION_FOLDER = /^[A-Za-z0-9_-]{1,64}$/;

export interface ChatOwnerFoldersOptions {
  fileSystem: FileSystemPort;
  root: string;
  pendingRoot: string;
  quotaBytes: number;
  /** The names a store writes; anything else in a folder is never moved. */
  fileName: RegExp;
  countsToQuota(this: void, name: string): boolean;
  maxCopyFileBytes(this: void, name: string): number;
  invalidOwner: string;
  onWarning?: (error: unknown) => void;
}

/**
 * One folder per chat, and one per session in a separate root for a chat that has no id yet. Every
 * name that reaches a path is checked, a session stays readable under its chat while its files
 * move, and operations run one at a time so a chat's size limit holds under concurrent writes.
 */
export class ChatOwnerFolders {
  private readonly redirects = new Map<string, string>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ChatOwnerFoldersOptions) {}

  serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  folderOf(owner: ChatImageOwner): string | undefined {
    if (owner.kind === "chat") {
      return isSafeChatId(owner.id) && owner.id.length <= MAX_CHAT_ID_CHARS
        ? resolveInsideVaultFolder(this.options.root, owner.id)
        : undefined;
    }
    return SESSION_FOLDER.test(owner.sessionId)
      ? resolveInsideVaultFolder(this.options.pendingRoot, owner.sessionId)
      : undefined;
  }

  /** Where a new file goes: a session that was already moved writes into its chat. */
  writeFolder(owner: ChatImageOwner): string | undefined {
    const chatId = owner.kind === "pending" ? this.redirects.get(owner.sessionId) : undefined;
    return this.folderOf(chatId === undefined ? owner : { kind: "chat", id: chatId });
  }

  /** Every folder that may hold a file of the owner, the one written to first. */
  readFolders(owner: ChatImageOwner): string[] {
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

  /** The bytes that count against the limit; a folder that cannot be measured counts as full. */
  async usedBytes(folders: readonly string[]): Promise<number> {
    const { fileSystem } = this.options;
    try {
      let total = 0;
      for (const folder of folders) {
        if (!(await fileSystem.exists(folder))) continue;
        for (const entry of await fileSystem.list(folder)) {
          if (entry.kind !== "file" || !this.options.countsToQuota(entry.name)) continue;
          total += (await fileSystem.stat(entry.path))?.size ?? 0;
        }
      }
      return total;
    } catch (error) {
      this.options.onWarning?.(error);
      return Number.POSITIVE_INFINITY;
    }
  }

  /** Moves a session's files into its chat, refusing a move that would pass the chat's limit. */
  adopt(sessionId: string, chatId: string): Promise<void> {
    return this.serial(async () => {
      const from = this.folderOf({ kind: "pending", sessionId });
      const to = this.folderOf({ kind: "chat", id: chatId });
      if (!from || !to) throw new Error(this.options.invalidOwner);
      this.redirects.set(sessionId, chatId);
      const { fileSystem } = this.options;
      if (!(await fileSystem.exists(from))) return;
      const entries = (await fileSystem.list(from)).filter(
        (entry) => entry.kind === "file" && this.options.fileName.test(entry.name),
      );
      if ((await this.usedBytes([to, from])) > this.options.quotaBytes) {
        throw new Error("The stored files of the session do not fit the limit of the chat.");
      }
      await fileSystem.createFolder(to);
      for (const entry of entries) await fileSystem.rename(entry.path, `${to}/${entry.name}`);
      await fileSystem.removeFolder(from, { recursive: true });
    });
  }

  /** Copies only files owned by the store and releases partial copies on failure. */
  copy(owner: ChatImageOwner, chatId: string): Promise<() => Promise<void>> {
    return this.serial(async () => {
      const target = this.folderOf({ kind: "chat", id: chatId });
      if (!target || !this.folderOf(owner)) throw new Error(this.options.invalidOwner);
      const { fileSystem, fileName, quotaBytes, countsToQuota, maxCopyFileBytes } = this.options;
      if (await fileSystem.exists(target)) throw new Error("Chat file destination already exists.");
      const copied = new Set<string>();
      let countedBytes = 0;
      let otherBytes = 0;
      const clean = async (): Promise<void> => {
        for (const name of copied) await fileSystem.removeReplaceable(`${target}/${name}`);
        if ((await fileSystem.exists(target)) && (await fileSystem.list(target)).length === 0) {
          await fileSystem.removeFolder(target);
        }
      };
      try {
        for (const folder of this.readFolders(owner)) {
          if (!(await fileSystem.exists(folder))) continue;
          for (const entry of await fileSystem.list(folder)) {
            const { name, kind } = entry;
            if (kind !== "file" || !fileName.test(name) || copied.has(name)) continue;
            const source = `${folder}/${name}`;
            const stat = await fileSystem.stat(source);
            if (
              stat?.kind !== "file" ||
              !Number.isSafeInteger(stat.size) ||
              stat.size < 0 ||
              stat.size > maxCopyFileBytes(name)
            ) {
              throw new Error("Invalid stored chat file size.");
            }
            if (countsToQuota(name)) countedBytes += stat.size;
            else otherBytes += stat.size;
            if (countedBytes > quotaBytes || otherBytes > quotaBytes) {
              throw new Error("Stored files exceed the chat quota.");
            }
            const bytes = await fileSystem.readBinary(source);
            if (bytes.byteLength !== stat.size) throw new Error("Stored chat file size changed.");
            const path = `${target}/${name}`;
            if (await fileSystem.exists(path)) {
              throw new Error("Chat file destination already exists.");
            }
            copied.add(name);
            await fileSystem.writeBinary(path, bytes);
          }
        }
      } catch (error) {
        if (copied.size) await clean().catch(this.options.onWarning ?? (() => undefined));
        throw error;
      }
      return () => (copied.size ? this.serial(clean) : Promise.resolve());
    });
  }

  delete(owner: ChatImageOwner): Promise<void> {
    return this.serial(async () => {
      const folder = this.folderOf(owner);
      if (!folder) throw new Error(this.options.invalidOwner);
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

  /** Removes every pending folder, which no session of a new plugin load can own. */
  sweepPending(after?: Promise<unknown>): Promise<void> {
    return this.serial(async () => {
      await after;
      const { fileSystem, pendingRoot } = this.options;
      if (!(await fileSystem.exists(pendingRoot))) return;
      for (const entry of await fileSystem.list(pendingRoot)) {
        if (entry.kind === "folder" && SESSION_FOLDER.test(entry.name)) {
          await this.removeFolder(entry.path);
        }
      }
      this.redirects.clear();
    });
  }

  private async removeFolder(folder: string): Promise<void> {
    const { fileSystem } = this.options;
    if (await fileSystem.exists(folder)) await fileSystem.removeFolder(folder, { recursive: true });
  }
}
