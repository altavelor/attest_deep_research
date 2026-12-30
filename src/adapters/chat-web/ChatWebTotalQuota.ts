import type { FileSystemPort } from "@application/ports";
import { isSafeChatId } from "@core/chat/savedChat";
import { ConcurrencyLimiter, resolveInsideVaultFolder } from "@shared";
import { chatFolderSize } from "./ChatWebPageFiles";

export interface ChatWebTotalQuotaContext {
  fileSystem: FileSystemPort;
  root: string;
  limits: { readonly totalBytes: number };
  chat(chatId: string): {
    lastUse(): Promise<string | undefined>;
    release(bytes: number): Promise<number | undefined>;
  };
  isCopyTarget(chatId: string): boolean;
  isCopyingFolder: (chatId: string) => boolean;
  disposed(): boolean;
  onWarning: (error: unknown) => void;
}

/** Keeps all chat indexes together within one size limit by evicting from the least recently used chats. */
export class ChatWebTotalQuota {
  private measured?: Promise<Map<string, number>>;
  private readonly enforcement = new ConcurrencyLimiter(1);
  private exceeded = false;

  constructor(private readonly context: ChatWebTotalQuotaContext) {}

  /** Measures the disk afresh, so folders removed outside the plugin are not counted. */
  async size(): Promise<number> {
    return total(await this.measure());
  }

  async written(chatId: string, bytes: number, copySource?: string): Promise<void> {
    try {
      await this.enforcement.run(async () => {
        const sizes = await this.sizes();
        sizes.set(chatId, bytes);
        await this.enforce(sizes, chatId, copySource);
      });
    } catch (error) {
      this.context.onWarning(error);
    }
  }

  private async enforce(
    sizes: Map<string, number>,
    writer: string,
    copySource?: string,
  ): Promise<void> {
    const excess = () => total(sizes) - this.context.limits.totalBytes;
    if (excess() > 0 && !this.context.disposed()) await this.refresh(sizes, writer);
    if (this.context.disposed()) return;
    if (excess() <= 0) {
      this.exceeded = false;
      return;
    }
    for (const chatId of await this.leastRecentlyUsed(sizes, writer, copySource)) {
      if (excess() <= 0 || this.context.disposed()) break;
      if (this.context.isCopyTarget(chatId)) continue;
      try {
        const size = await this.context.chat(chatId).release(excess());
        if (size !== undefined) sizes.set(chatId, size);
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) this.context.onWarning(error);
      }
    }
    if (excess() <= 0) this.exceeded = false;
    else if (!this.exceeded && !this.context.disposed()) {
      this.exceeded = true;
      this.context.onWarning(
        new Error("The chat web indexes exceed the total size limit; only protected pages remain."),
      );
    }
  }

  private async refresh(sizes: Map<string, number>, writer: string): Promise<void> {
    const current = await this.measure();
    for (const chatId of sizes.keys()) {
      if (chatId !== writer && !current.has(chatId)) sizes.delete(chatId);
    }
    for (const [chatId, size] of current) {
      if (chatId !== writer) sizes.set(chatId, size);
    }
  }

  private async leastRecentlyUsed(
    sizes: Map<string, number>,
    writer: string,
    copySource?: string,
  ): Promise<string[]> {
    const chats: { chatId: string; lastUse: string }[] = [];
    for (const [chatId, size] of sizes) {
      if (chatId === writer || size <= 0 || this.context.isCopyTarget(chatId)) continue;
      const lastUse = await this.context
        .chat(chatId)
        .lastUse()
        .catch((error: unknown) => this.context.onWarning(error));
      if (lastUse) chats.push({ chatId, lastUse });
    }
    return chats
      .sort(
        (left, right) =>
          Number(left.chatId === copySource) - Number(right.chatId === copySource) ||
          left.lastUse.localeCompare(right.lastUse),
      )
      .map(({ chatId }) => chatId);
  }

  private sizes(): Promise<Map<string, number>> {
    return (this.measured ??= this.measure().catch((error: unknown) => {
      this.measured = undefined;
      throw error;
    }));
  }

  private async measure(): Promise<Map<string, number>> {
    const { fileSystem, root, onWarning, isCopyingFolder } = this.context;
    const sizes = new Map<string, number>();
    if (!(await fileSystem.exists(root))) return sizes;
    for (const { kind, name } of await fileSystem.list(root)) {
      if (kind !== "folder" || !isSafeChatId(name) || isCopyingFolder(name)) continue;
      try {
        const folder = resolveInsideVaultFolder(root, name);
        const size = await chatIndexSize(fileSystem, folder);
        if (!isCopyingFolder(name)) sizes.set(name, size);
      } catch (error) {
        onWarning(error);
      }
    }
    return sizes;
  }
}

async function chatIndexSize(fileSystem: FileSystemPort, folder: string): Promise<number> {
  const manifest = await fileSystem.stat(resolveInsideVaultFolder(folder, "pages.json"));
  const pages = await chatFolderSize(fileSystem, resolveInsideVaultFolder(folder, "pages"));
  const vectors = await chatFolderSize(fileSystem, resolveInsideVaultFolder(folder, "vectors"));
  return (manifest?.size ?? 0) + pages + vectors;
}

function total(sizes: Map<string, number>): number {
  let bytes = 0;
  for (const size of sizes.values()) bytes += size;
  return bytes;
}
