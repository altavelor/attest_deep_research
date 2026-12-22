import type { ChatRepository } from "@application/ports";
import {
  forkChatSession,
  type ForkContext,
  type ForkResult,
  type ForkSource,
} from "./forkChatSession";

export class ChatForkActivity {
  private readonly sources = new Set<string>();
  private readonly targets = new Map<string, Promise<void>>();
  private readonly creating = new Set<Promise<unknown>>();

  /** During creation, the saved file can be visible before its ID reaches the manager. */
  blocks(chatId: string | null): boolean {
    return (
      chatId !== null &&
      (this.creating.size > 0 ||
        this.sources.has(chatId.toLowerCase()) ||
        this.targets.has(chatId.toLowerCase()))
    );
  }

  pendingDestination(chatId: string | null): Promise<void> | undefined {
    if (chatId === null) return undefined;
    const key = chatId.toLowerCase();
    return this.creating.size
      ? Promise.allSettled(this.creating).then(() => this.targets.get(key))
      : this.targets.get(key);
  }

  async fork(context: ForkContext, source: ForkSource, title: string): Promise<ForkResult> {
    const sourceId =
      "chatId" in source ? source.chatId : (context.sessionState(source.sessionId)?.chatId ?? null);
    if (this.blocks(sourceId)) return { ok: false, refusal: "run-active" };
    const sourceKey = sourceId?.toLowerCase();
    if (sourceKey !== undefined) this.sources.add(sourceKey);
    let targetKey: string | undefined;
    let releaseTarget: (() => void) | undefined;
    const finished = new Promise<void>((resolve) => {
      releaseTarget = resolve;
    });
    const repository = trackForkCreation(context.repository, async (input) => {
      const creating = Promise.resolve()
        .then(() => context.repository.saveChat(input))
        .then((saved) => {
          targetKey = saved.id.toLowerCase();
          this.targets.set(targetKey, finished);
          return saved;
        });
      this.creating.add(creating);
      try {
        return await creating;
      } finally {
        this.creating.delete(creating);
      }
    });
    try {
      return await forkChatSession({ ...context, repository }, source, title);
    } finally {
      if (sourceKey !== undefined) this.sources.delete(sourceKey);
      if (targetKey !== undefined) this.targets.delete(targetKey);
      releaseTarget?.();
    }
  }
}

function trackForkCreation(
  repository: ChatRepository,
  saveChat: ChatRepository["saveChat"],
): ChatRepository {
  return {
    saveChat,
    listChats: repository.listChats.bind(repository),
    loadChat: repository.loadChat.bind(repository),
    renameChat: repository.renameChat.bind(repository),
    setChatFavorite: repository.setChatFavorite.bind(repository),
    setChatUnreadCompletion: repository.setChatUnreadCompletion.bind(repository),
    setChatRunState: repository.setChatRunState.bind(repository),
    deleteChat: repository.deleteChat.bind(repository),
    loadChatDocument: repository.loadChatDocument.bind(repository),
    commitChatDocument: repository.commitChatDocument.bind(repository),
  };
}
