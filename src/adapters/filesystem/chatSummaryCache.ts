import type { FileSystemPort } from "@application/ports";
import type { SavedChatSummary } from "@core/chat/savedChat";

interface SummaryEntry {
  stamp: string;
  summary: SavedChatSummary | null;
}

/**
 * Remembers the summary of each chat file together with the size and modification time it was read
 * at, so a listing parses only the files that changed. A mutation through this process drops the
 * entry and keeps a summary read before it from being stored.
 */
export class ChatSummaryCache {
  private entries = new Map<string, SummaryEntry>();
  private epoch = 0;

  /** Returns the remembered summary of a file whose stamp is unchanged, or undefined. */
  recall(path: string, stamp: string | null): SavedChatSummary | null | undefined {
    const entry = this.entries.get(path);
    return stamp !== null && entry?.stamp === stamp ? entry.summary : undefined;
  }

  /** Marks the start of a read; the result is stored only if no mutation happened since. */
  begin(): number {
    return this.epoch;
  }

  remember(
    path: string,
    stamp: string | null,
    summary: SavedChatSummary | null,
    began: number,
  ): void {
    if (stamp !== null && began === this.epoch) this.entries.set(path, { stamp, summary });
  }

  invalidate(path: string): void {
    this.epoch += 1;
    this.entries.delete(path);
  }

  /** Forgets the entries of files that are no longer listed. */
  retain(paths: ReadonlySet<string>): void {
    for (const path of this.entries.keys()) if (!paths.has(path)) this.entries.delete(path);
  }
}

const caches = new WeakMap<FileSystemPort, ChatSummaryCache>();

/** Returns the summary cache shared by every repository over the same file system. */
export function chatSummaryCacheOf(fileSystem: FileSystemPort): ChatSummaryCache {
  let cache = caches.get(fileSystem);
  if (!cache) {
    cache = new ChatSummaryCache();
    caches.set(fileSystem, cache);
  }
  return cache;
}
