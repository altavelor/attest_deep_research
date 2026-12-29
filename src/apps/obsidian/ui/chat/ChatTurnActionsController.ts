import type { Translate } from "@adapters/i18n";
import type {
  ChatSessionManager,
  ForkResult,
  ForkSource,
  RollbackOutcome,
  RollbackPreview,
} from "@application/use-cases/chat";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import { normalizeTitle } from "@core/chat/savedChat";
import { toUserMessage } from "@core/errors";
import { rollbackRefusalText } from "./rollbackRefusalText";

export interface ChatTurnActionsContext {
  sessions: Pick<
    ChatSessionManager,
    "forkChat" | "getSession" | "previewRollback" | "rollbackLastTurn"
  >;
  isDisplayed: (sessionId: string) => boolean;
  t: Translate;
  notify: (message: string) => void;
  chatTitle: (source: ForkSource) => string;
  refreshSavedChats: () => Promise<void>;
  openFork: (chatId: string) => Promise<void>;
  closeSubAgents: (sessionId: string) => void;
  restoreAttachments: (sessionId: string, attachments: readonly ChatAttachment[]) => void;
  resetViewState: () => void;
  renderAll: () => void;
  focusComposer: () => void;
  openRollbackModal: (preview: RollbackPreview, onConfirm: () => void) => void;
}

/** Runs the chat-level actions of the transcript and the history list. */
export class ChatTurnActionsController {
  private forking = false;
  private rollingBack = false;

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

  /** Previews the last turn and removes it once the user confirms. */
  async rollback(sessionId: string): Promise<void> {
    await this.exclusiveRollback(() => this.ask(sessionId));
  }

  /** Opens the confirmation, unless the reader has moved to another chat during the preview. */
  private async ask(sessionId: string): Promise<void> {
    const messageCount = this.messageCount(sessionId);
    const outcome = await this.context.sessions.previewRollback(sessionId);
    if (!this.context.isDisplayed(sessionId)) return;
    if (!outcome.ok) this.reportRefusedRollback(outcome);
    else {
      this.context.openRollbackModal(
        outcome.preview,
        () => void this.confirm(sessionId, messageCount),
      );
    }
  }

  private async confirm(sessionId: string, previewedCount: number): Promise<void> {
    await this.exclusiveRollback(async () => {
      if (!this.context.isDisplayed(sessionId)) return;
      if (this.messageCount(sessionId) !== previewedCount) return this.ask(sessionId);
      const outcome = await this.context.sessions.rollbackLastTurn(sessionId);
      if (!outcome.ok) {
        this.reportRefusedRollback(outcome);
        if (this.context.isDisplayed(sessionId)) this.context.renderAll();
        return;
      }
      if (outcome.attachments) this.context.restoreAttachments(sessionId, outcome.attachments);
      this.context.closeSubAgents(sessionId);
      if (this.context.isDisplayed(sessionId)) {
        this.context.resetViewState();
        this.context.renderAll();
        this.context.focusComposer();
      }
      this.context.notify(this.context.t("chat.notice.rolledBack"));
    });
  }

  private messageCount(sessionId: string): number {
    return this.context.sessions.getSession(sessionId)?.messages.length ?? 0;
  }

  private async exclusiveRollback(run: () => Promise<void>): Promise<void> {
    if (this.rollingBack) return;
    this.rollingBack = true;
    try {
      await run();
    } catch (error) {
      this.context.notify(toUserMessage(error));
    } finally {
      this.rollingBack = false;
    }
  }

  private reportRefusedRollback(outcome: Exclude<RollbackOutcome, { ok: true }>): void {
    const { t, notify } = this.context;
    notify(
      "refusal" in outcome
        ? rollbackRefusalText(outcome.refusal, t)
        : t("chat.notice.rollbackFailed", { reason: toUserMessage(outcome.error) }),
    );
  }

  private async report(result: ForkResult): Promise<void> {
    const { t, notify, refreshSavedChats, openFork } = this.context;
    if (result.ok) {
      await refreshSavedChats();
      await openFork(result.chatId);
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
