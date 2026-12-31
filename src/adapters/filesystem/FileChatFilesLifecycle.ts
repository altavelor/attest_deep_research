import type { ChatFilesLifecycle, ChatImageOwner } from "@application/ports";

/** A store whose sweep can be told to wait for work it does not run itself. */
export interface SweptStore extends ChatFilesLifecycle {
  sweepPending(after?: Promise<unknown>): Promise<void>;
}

/**
 * Applies the chat's life to the stored pictures and the stored files, in that order. A failure of
 * one store does not keep the other from being tried; the first failure is thrown. The moves in
 * flight are shared with other instances, so a sweep never removes a folder that is being moved.
 */
export class FileChatFilesLifecycle implements ChatFilesLifecycle {
  constructor(
    private readonly stores: { images: SweptStore; files: SweptStore },
    private readonly moves: Set<Promise<unknown>> = new Set(),
  ) {}

  adopt(sessionId: string, chatId: string): Promise<void> {
    const move = this.each((store) => store.adopt(sessionId, chatId));
    const done = (): boolean => this.moves.delete(settled);
    const settled: Promise<unknown> = move.then(done, done);
    this.moves.add(settled);
    return move;
  }

  async copy(source: ChatImageOwner, chatId: string): Promise<() => Promise<void>> {
    const cleanImages = await this.stores.images.copy(source, chatId);
    try {
      const cleanFiles = await this.stores.files.copy(source, chatId);
      return async () => {
        await Promise.all([cleanImages(), cleanFiles()]);
      };
    } catch (error) {
      try {
        await cleanImages();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "The chat file copy and cleanup failed.", {
          cause: cleanupError,
        });
      }
      throw error;
    }
  }

  delete(owner: ChatImageOwner): Promise<void> {
    return this.each((store) => store.delete(owner));
  }

  /** Both sweeps are queued at once, so nothing a store is asked later can run before them. */
  async sweepPending(): Promise<void> {
    const earlier = Promise.all([...this.moves]);
    await Promise.all([
      this.stores.images.sweepPending(earlier),
      this.stores.files.sweepPending(earlier),
    ]);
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
