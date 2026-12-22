import { Notice, setIcon } from "obsidian";

import { lastActionMessageIndex } from "@core/chat/lastTurn";
import {
  ChatDisplayMessage,
  messageMarkdownContent,
  shouldShowAnswerNoteActions,
} from "@core/conversation";
import { copyToClipboard } from "@apps/obsidian/ui/shared/clipboard";
import type { ChatTranscriptOptions } from "./ChatTranscript";
import { messageDisplayContent } from "./conversationFormatting";
import { isIntermediateResearchMessage } from "./deep-research/researchMessageActions";

/**
 * Renders the per-message actions: editing and copying for a question, copying and note actions for
 * an answer, and forking and rolling back on the last message. An answer that follows a workflow timeline carries them
 * at the top of its final answer block; every other message carries them in its header row.
 */
export function renderMessageActions(
  messageEl: HTMLElement,
  message: ChatDisplayMessage,
  index: number,
  options: ChatTranscriptOptions,
): void {
  messageEl.querySelector(".attest-chat__message-actions")?.remove();
  if (isIntermediateResearchMessage(message, options.research)) return;
  const answerHeader = messageEl.querySelector<HTMLElement>(".attest-chat__answer-header");
  const host =
    answerHeader?.parentElement ??
    messageEl.querySelector<HTMLElement>(".attest-chat__message-header");
  if (!host) return;
  let actions: HTMLElement | null = null;
  const ensureActions = (): HTMLElement => {
    if (actions) return actions;
    actions = host.createDiv({ cls: "attest-chat__message-actions" });
    answerHeader?.after(actions);
    return actions;
  };
  const createCopyButton = (): void => {
    createMessageIconButton(
      ensureActions(),
      "copy",
      options.t("chat.message.copy"),
      "attest-chat__message-copy",
      () => {
        void copyToClipboard(messageDisplayContent(message), options.t);
      },
    );
  };
  if (message.role === "user") {
    createMessageIconButton(
      ensureActions(),
      "pencil",
      options.t("chat.message.edit"),
      "attest-chat__message-edit",
      () => options.onEditQuestion(index),
    );
    createCopyButton();
  } else if (messageMarkdownContent(message).trim().length > 0) {
    createCopyButton();
  }
  if (message.role === "assistant" && shouldShowAnswerNoteActions(message)) {
    createMessageIconButton(
      ensureActions(),
      "file-plus-2",
      options.t("chat.answer.saveToNewNote"),
      "attest-chat__message-save-answer",
      () => options.onSaveAnswerToNewNote(message.answer!),
    );
    createMessageIconButton(
      ensureActions(),
      "file-input",
      options.t("chat.answer.appendToActiveNote"),
      "attest-chat__message-append-answer",
      () => options.onAppendAnswerToActiveNote(message.answer!),
    );
  }
  const { forkAction, rollbackAction } = options;
  if ((forkAction || rollbackAction) && index === lastActionMessageIndex(options.messages)) {
    if (ensureActions().childElementCount > 0) {
      ensureActions().createSpan({ cls: "attest-chat__message-actions-separator" });
    }
    if (forkAction) {
      createMessageIconButton(
        ensureActions(),
        "git-fork",
        options.t("chat.message.fork"),
        "attest-chat__message-fork",
        forkAction,
      );
    }
    if (rollbackAction) createRollbackButton(ensureActions(), rollbackAction, options);
  }
}

/** Keeps a refused rollback clickable so that touch screens can show the reason too. */
function createRollbackButton(
  containerEl: HTMLElement,
  { disabledReason, onRollback }: NonNullable<ChatTranscriptOptions["rollbackAction"]>,
  options: ChatTranscriptOptions,
): void {
  const button = createMessageIconButton(
    containerEl,
    "undo-2",
    options.t("chat.message.rollback"),
    "attest-chat__message-rollback",
    () => {
      if (disabledReason === null) onRollback();
      else new Notice(disabledReason);
    },
  );
  if (disabledReason === null) return;
  button.addClass("is-disabled");
  button.setAttr("aria-disabled", "true");
  button.setAttr("title", disabledReason);
}

function createMessageIconButton(
  containerEl: HTMLElement,
  icon: string,
  label: string,
  className: string,
  onClick: () => void,
): HTMLButtonElement {
  const button = containerEl.createEl("button", {
    cls: className,
    attr: { type: "button", "aria-label": label, title: label },
  });
  setIcon(button, icon);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}
