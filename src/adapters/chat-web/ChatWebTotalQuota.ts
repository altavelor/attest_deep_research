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
  disposed(): boolean;
  onWarning(error: unknown): void;
}

/** Keeps all chat indexes together within one size limit by evicting from the least recently used chats. */
export class ChatWebTotalQuota {
  private measured?: Promise<Map<string, number>>;
  private readonly enforcement = new ConcurrencyLimiter(1);
  private exceeded = false;

  constructor(private readonly context: ChatWebTotalQuotaContext) {}

  async size(): Promise<number> {
    return total(await this.sizes());
  }

  async written(chatId: string, bytes: number): Promise<void> {
    try {
      const sizes = await this.sizes();
      sizes.set(chatId, bytes);
      await this.enforcement.run(() => this.enforce(sizes, chatId));
    } catch (error) {
      this.context.onWarning(error);
    }
  }

  async resized(chatId: string, bytes: number): Promise<void> {
    if (!this.measured) return;
    try {
      (await this.measured).set(chatId, bytes);
    } catch (error) {
      this.context.onWarning(error);
    }
  }

  private async enforce(sizes: Map<string, number>, writer: string): Promise<void> {
    const excess = () => total(sizes) - this.context.limits.totalBytes;
    if (this.context.disposed()) return;
    if (excess() <= 0) {
      this.exceeded = false;
      return;
    }
    for (const chatId of await this.leastRecentlyUsed(sizes, writer)) {
      if (excess() <= 0 || this.context.disposed()) break;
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

  private async leastRecentlyUsed(sizes: Map<string, number>, writer: string): Promise<string[]> {
    const chats: { chatId: string; lastUse: string }[] = [];
    for (const [chatId, size] of sizes) {
      if (chatId === writer || size <= 0) continue;
      const lastUse = await this.context
        .chat(chatId)
        .lastUse()
        .catch((error: unknown) => this.context.onWarning(error));
      if (lastUse) chats.push({ chatId, lastUse });
    }
    return chats
      .sort((left, right) => left.lastUse.localeCompare(right.lastUse))
      .map(({ chatId }) => chatId);
  }

  private sizes(): Promise<Map<string, number>> {
    return (this.measured ??= this.measure().catch((error: unknown) => {
      this.measured = undefined;
      throw error;
    }));
  }

  private async measure(): Promise<Map<string, number>> {
    const { fileSystem, root, onWarning } = this.context;
    const sizes = new Map<string, number>();
    if (!(await fileSystem.exists(root))) return sizes;
    for (const { kind, name } of await fileSystem.list(root)) {
      if (kind !== "folder" || !isSafeChatId(name)) continue;
      try {
        const folder = resolveInsideVaultFolder(root, name);
        sizes.set(name, await chatFolderSize(fileSystem, folder));
      } catch (error) {
        onWarning(error);
      }
    }
    return sizes;
  }
}

function total(sizes: Map<string, number>): number {
  let bytes = 0;
  for (const size of sizes.values()) bytes += size;
  return bytes;
}
