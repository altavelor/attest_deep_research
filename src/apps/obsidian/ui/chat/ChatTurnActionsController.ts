import type { Translate } from "@adapters/i18n";
import type { ChatSessionManager, ForkResult, ForkSource } from "@application/use-cases/chat";
import { normalizeTitle } from "@core/chat/savedChat";
import { toUserMessage } from "@core/errors";

export interface ChatTurnActionsContext {
  sessions: Pick<ChatSessionManager, "forkChat">;
  t: Translate;
  notify: (message: string) => void;
  chatTitle: (source: ForkSource) => string;
  refreshSavedChats: () => Promise<void>;
  openChat: (chatId: string) => Promise<void>;
}

/** Runs the chat-level actions of the transcript and the history list. */
export class ChatTurnActionsController {
  private forking = false;

  constructor(private readonly context: ChatTurnActionsContext) {}

  async fork(source: ForkSource): Promise<void> {
    if (this.forking) return;
    this.forking = true;
    try {
      const { sessions, t } = this.context;
      const title = t("chat.fork.title", {
        title: normalizeTitle(this.context.chatTitle(source)),
      });
      await this.report(await sessions.forkChat(source, title));
    } catch (error) {
      this.context.notify(toUserMessage(error));
    } finally {
      this.forking = false;
    }
  }

  private async report(result: ForkResult): Promise<void> {
    const { t, notify, refreshSavedChats, openChat } = this.context;
    if (result.ok) {
      await refreshSavedChats();
      await openChat(result.chatId);
      notify(t("chat.notice.chatForked"));
    } else if ("error" in result) {
      notify(t("chat.notice.forkFailed", { reason: toUserMessage(result.error) }));
    } else if (result.refusal === "run-active") {
      notify(t("chat.notice.forkBlocked"));
    } else if (result.refusal === "missing") {
      notify(t("chat.notice.savedChatNotFound"));
      await refreshSavedChats();
    }
  }
}
