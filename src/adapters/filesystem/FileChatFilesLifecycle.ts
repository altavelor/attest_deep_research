import type { ChatFilesLifecycle, ChatImageOwner } from "@application/ports";

/**
 * Applies the chat's life to the stored pictures and the stored files, in that order. A failure of
 * one store does not keep the other from being tried; the first failure is thrown.
 */
export class FileChatFilesLifecycle implements ChatFilesLifecycle {
  constructor(private readonly stores: { images: ChatFilesLifecycle; files: ChatFilesLifecycle }) {}

  adopt(sessionId: string, chatId: string): Promise<void> {
    return this.each((store) => store.adopt(sessionId, chatId));
  }

  delete(owner: ChatImageOwner): Promise<void> {
    return this.each((store) => store.delete(owner));
  }

  /** Both sweeps are queued at once, so nothing a store is asked later can run before them. */
  async sweepPending(): Promise<void> {
    await Promise.all([this.stores.images.sweepPending(), this.stores.files.sweepPending()]);
  }

  private async each(work: (store: ChatFilesLifecycle) => Promise<void>): Promise<void> {
    const failures: unknown[] = [];
    for (const store of [this.stores.images, this.stores.files]) {
      try {
        await work(store);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }
}
