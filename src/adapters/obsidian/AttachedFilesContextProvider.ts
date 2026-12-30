import type { AttachedFileStore, ChatImageOwner, ContextFileProvider } from "@application/ports";
import {
  attachedFilePath,
  isAttachedFilePath,
  parseAttachedFilePath,
} from "@core/chat/attachedFile";

export interface AttachedFilesContextProviderOptions {
  vault: ContextFileProvider;
  store: AttachedFileStore;
  getOwner(): ChatImageOwner;
}

/**
 * The documents of one chat: the vault's, and the files the chat keeps from disk. A stored file
 * answers only to the path that carries its stored name, since the extension of that name picks
 * how the bytes are read, and a missing one fails instead of reading as empty.
 */
export class AttachedFilesContextProvider implements ContextFileProvider {
  private readonly savedTimes = new Map<string, number>();

  constructor(private readonly options: AttachedFilesContextProviderOptions) {}

  async listPaths(): Promise<string[]> {
    const vault = await this.options.vault.listPaths();
    const files = await this.options.store.list(this.options.getOwner());
    return [...vault, ...files.map(attachedFilePath)];
  }

  async readFile(path: string): Promise<ArrayBuffer | string> {
    if (!isAttachedFilePath(path)) return this.options.vault.readFile(path);
    const stored = await this.read(path);
    if (!stored) throw new Error("The attached file is no longer available.");
    return new Uint8Array(stored.bytes).buffer;
  }

  async getModifiedTime(path: string): Promise<number> {
    if (!isAttachedFilePath(path)) return (await this.options.vault.getModifiedTime?.(path)) ?? 0;
    return this.savedTimes.get(path) ?? (await this.read(path))?.savedAt ?? 0;
  }

  async getSize(path: string): Promise<number> {
    if (!isAttachedFilePath(path)) return (await this.options.vault.getSize?.(path)) ?? 0;
    const parsed = parseAttachedFilePath(path);
    if (!parsed) return 0;
    const files = await this.options.store.list(this.options.getOwner());
    return files.find((file) => file.id === parsed.id && file.name === parsed.name)?.bytes ?? 0;
  }

  private async read(path: string): Promise<{ bytes: Uint8Array; savedAt: number } | undefined> {
    const parsed = parseAttachedFilePath(path);
    if (!parsed) return undefined;
    const stored = await this.options.store.read(this.options.getOwner(), parsed.id);
    if (stored?.name !== parsed.name) return undefined;
    this.savedTimes.set(path, stored.savedAt);
    return stored;
  }
}
