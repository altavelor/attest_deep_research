import { expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import {
  ChatTurnActionsController,
  type ChatTurnActionsContext,
} from "@apps/obsidian/ui/chat/ChatTurnActionsController";
import { settle } from "../support/async";

it("reports refused actions and leaves alone a chat that is no longer on screen", async () => {
  const sessions = {
    forkChat: vi.fn<ChatTurnActionsContext["sessions"]["forkChat"]>(),
    getSession: vi.fn(() => undefined),
    previewRollback: vi.fn<ChatTurnActionsContext["sessions"]["previewRollback"]>(),
    rollbackLastTurn: vi.fn<ChatTurnActionsContext["sessions"]["rollbackLastTurn"]>(),
  };
  const notify = vi.fn();
  const renderAll = vi.fn();
  const refreshSavedChats = vi.fn(async () => {});
  let confirm = (): void => {};
  let displayed = true;
  const resetViewState = vi.fn();
  const controller = new ChatTurnActionsController({
    sessions,
    t: createTranslator("en").t,
    notify,
    isDisplayed: () => displayed,
    chatTitle: () => "Chat",
    refreshSavedChats,
    openChat: async () => {},
    closeSubAgents: () => {},
    restoreAttachments: () => {},
    resetViewState,
    renderAll,
    focusComposer: () => {},
    openRollbackModal: (_preview, onConfirm) => {
      confirm = onConfirm;
    },
  });

  sessions.forkChat.mockResolvedValueOnce({ ok: false, refusal: "run-active" });
  await controller.fork({ chatId: "one" });
  sessions.forkChat.mockResolvedValueOnce({ ok: false, refusal: "missing" });
  await controller.fork({ chatId: "one" });
  expect(refreshSavedChats).toHaveBeenCalledOnce();

  sessions.previewRollback.mockResolvedValueOnce({ ok: false, error: new Error("Broken") });
  await controller.rollback("session");
  sessions.previewRollback.mockResolvedValueOnce({
    ok: true,
    preview: { question: "Why?", counts: { messages: 2, webPages: 0, subAgentSessions: 0 } },
  });
  await controller.rollback("session");
  sessions.rollbackLastTurn.mockResolvedValueOnce({ ok: false, refusal: "run-active" });
  confirm();
  await settle();

  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Stop the run before forking this chat.",
    "Saved chat was not found.",
    "The turn could not be rolled back: Something went wrong in Attest.",
    "Stop the run before rolling back.",
  ]);
  expect(renderAll).toHaveBeenCalledOnce();

  sessions.previewRollback.mockResolvedValue({
    ok: true,
    preview: { question: "Why?", counts: { messages: 2, webPages: 0, subAgentSessions: 0 } },
  });
  await controller.rollback("session");
  displayed = false;
  confirm();
  await settle();
  expect(sessions.rollbackLastTurn).toHaveBeenCalledOnce();

  displayed = true;
  await controller.rollback("session");
  sessions.rollbackLastTurn.mockImplementationOnce(async () => {
    displayed = false;
    return {
      ok: true,
      preview: { question: "Why?", counts: { messages: 2, webPages: 0, subAgentSessions: 0 } },
    };
  });
  confirm();
  await settle();
  expect(resetViewState).not.toHaveBeenCalled();
  expect(notify).toHaveBeenLastCalledWith("Last turn rolled back");
});
