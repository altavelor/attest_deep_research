import type { ChatRepository } from "@application/ports";
import {
  forkChatSession,
  type ForkContext,
  type ForkResult,
  type ForkSource,
} from "./forkChatSession";

export class ChatForkActivity {
  private readonly sources = new Set<string>();
  private readonly targets = new Map<string, Promise<boolean>>();
  private readonly failedTargets = new Set<string>();
  private readonly creating = new Set<Promise<unknown>>();

  blocks(chatId: string | null): boolean {
    if (chatId === null) return false;
    const key = chatId.toLowerCase();
    return this.sources.has(key) || this.targets.has(key);
  }

  failed(chatId: string): boolean {
    return this.failedTargets.has(chatId.toLowerCase());
  }

  /** Waits until every in-flight creation has either reserved its chat ID or failed. */
  pendingCreation(chatId: string | null): Promise<unknown> | undefined {
    if (chatId !== null && !this.blocks(chatId) && this.creating.size) {
      return Promise.allSettled(this.creating);
    }
    return undefined;
  }

  pendingDestination(chatId: string | null): Promise<boolean> | undefined {
    if (chatId === null) return undefined;
    const key = chatId.toLowerCase();
    const creating = this.pendingCreation(chatId);
    return creating
      ? creating.then(() => this.targets.get(key) ?? !this.failed(chatId))
      : this.targets.get(key);
  }

  async fork(
    context: ForkContext,
    source: ForkSource,
    title: string,
    sourceId: string | null,
    discardTarget: (chatId: string) => Promise<void>,
  ): Promise<ForkResult> {
    if (this.blocks(sourceId)) return { ok: false, refusal: "run-active" };
    const sourceKey = sourceId?.toLowerCase();
    if (sourceKey !== undefined) this.sources.add(sourceKey);
    let targetId: string | undefined;
    let targetKey: string | undefined;
    let releaseTarget: ((ready: boolean) => void) | undefined;
    const finished = new Promise<boolean>((resolve) => {
      releaseTarget = resolve;
    });
    const repository = trackForkCreation(context.repository, async (change) => {
      const creating = Promise.resolve()
        .then(() => context.repository.commitChatDocument(change))
        .then((committed) => {
          targetId = committed.chat.id;
          targetKey = targetId.toLowerCase();
          this.failedTargets.delete(targetKey);
          this.targets.set(targetKey, finished);
          return committed;
        });
      this.creating.add(creating);
      try {
        return await creating;
      } finally {
        this.creating.delete(creating);
      }
    });
    let ready = false;
    try {
      const result = await forkChatSession({ ...context, repository }, source, title);
      ready = result.ok;
      return result;
    } finally {
      if (sourceKey !== undefined) this.sources.delete(sourceKey);
      if (targetId !== undefined && targetKey !== undefined) {
        if (!ready) {
          this.failedTargets.add(targetKey);
          await discardTarget(targetId).catch((error: unknown) => context.logError(error));
        }
        this.targets.delete(targetKey);
      }
      releaseTarget?.(ready);
    }
  }
}

function trackForkCreation(
  repository: ChatRepository,
  commitChatDocument: ChatRepository["commitChatDocument"],
): ChatRepository {
  return {
    commitChatDocument,
    saveChat: repository.saveChat.bind(repository),
    listChats: repository.listChats.bind(repository),
    loadChat: repository.loadChat.bind(repository),
    renameChat: repository.renameChat.bind(repository),
    setChatFavorite: repository.setChatFavorite.bind(repository),
    setChatUnreadCompletion: repository.setChatUnreadCompletion.bind(repository),
    setChatRunState: repository.setChatRunState.bind(repository),
    deleteChat: repository.deleteChat.bind(repository),
    loadChatDocument: repository.loadChatDocument.bind(repository),
  };
}
