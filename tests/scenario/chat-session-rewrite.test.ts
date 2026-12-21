import { describe, expect, it, vi } from "vitest";

import type { ChatRunRequest } from "@application/use-cases/chat";
import { chatInput, DOCUMENT_CHAT_SETTINGS, subAgentSection } from "../support/chatDocuments";
import { createTestSessionManager } from "../support/chatSessions";
import { realSubAgentChat } from "../support/chatSubAgentWiring";
import { MemoryFileSystem } from "../support/memoryFileSystem";

describe("session rewrite", () => {
  it("commits the live snapshot, then rebuilds the writer under the same session id", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(
      chatInput({
        messages: [
          ...chatInput().messages,
          { role: "user", content: "Last question", createdAt: "2026-10-26T10:01:00.000Z" },
        ],
        unreadCompletion: true,
      }),
    );
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    manager.update(sessionId, { draft: "Draft", attachedContextPaths: ["Attached.md"] });
    const updates: string[] = [];
    manager.subscribe((change) => {
      if (change.sessionId === sessionId) updates.push(change.kind);
    });

    const outcome = await manager.rewriteSession(sessionId, ({ chat, base }) => ({
      chatId: chat.id,
      base,
      chat: { ...chat, messages: chat.messages.slice(0, -1) },
    }));

    expect(outcome).toMatchObject({
      ok: true,
      chat: { id: saved.id, messages: chatInput().messages, attachedContextPaths: ["Attached.md"] },
    });
    expect(updates).toEqual(["messages", "status", "sub-agents"]);
    expect(manager.getSessionByChatId(saved.id)).toMatchObject({
      sessionId,
      messages: chatInput().messages,
      draft: "Draft",
      unreadCompletion: true,
    });
    manager.update(sessionId, { attachedContextPaths: ["After rewrite.md"] });
    await manager.save(sessionId);
    expect(await repository.loadChat(saved.id)).toMatchObject({
      messages: chatInput().messages,
      attachedContextPaths: ["After rewrite.md"],
    });
  });

  it("reopens sub-agent inspection over the rewritten section", async () => {
    const { manager, repository } = realSubAgentChat(new MemoryFileSystem());
    const state = subAgentSection();
    const saved = await repository.saveChat(chatInput());
    const { base } = (await repository.loadChatDocument(saved.id))!;
    await repository.commitChatDocument({ chatId: saved.id, base, subAgents: state });
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const subAgentId = state.records[0]!.session.subAgentSessionId;
    expect(await manager.getSubAgentInspection(sessionId)!.getSession(subAgentId)).not.toBeNull();

    expect(
      await manager.rewriteSession(sessionId, ({ chat, base }) => ({
        chatId: chat.id,
        base,
        subAgents: subAgentSection([], { revision: state.revision + 1 }),
      })),
    ).toMatchObject({ ok: true });

    expect(await manager.getSubAgentInspection(sessionId)!.getSession(subAgentId)).toBeNull();
  });

  it("keeps a usable runtime after a failed commit even if reloading also fails", async () => {
    for (const failReload of [false, true]) {
      const { manager, repository } = createTestSessionManager();
      const saved = await repository.saveChat(chatInput());
      const oldState = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
      const { sessionId } = oldState;
      const failure = new Error("Rewrite commit failed");
      const after = vi.fn();

      const result = await manager.rewriteSession(
        sessionId,
        ({ chat, base }) => {
          vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async () => {
            await repository.setChatUnreadCompletion(saved.id, true);
            throw failure;
          });
          if (failReload) {
            vi.spyOn(repository, "loadChat").mockRejectedValueOnce(new Error("Reload failed"));
          }
          return { chatId: chat.id, base, chat: { ...chat, messages: [] } };
        },
        after,
      );

      expect(result).toEqual({ ok: false, error: failure });
      expect(after).not.toHaveBeenCalled();
      expect(manager.getSession(sessionId)).toMatchObject({
        messages: saved.messages,
        unreadCompletion: !failReload,
      });
      manager.update(sessionId, { attachedContextPaths: ["Still writable.md"] });
      await manager.save(sessionId);
      expect(await repository.loadChat(saved.id)).toMatchObject({
        attachedContextPaths: ["Still writable.md"],
      });
    }
  });

  it("blocks other writes through the after hook and logs its failure after a successful commit", async () => {
    const logError = vi.fn();
    const { manager, repository } = createTestSessionManager({ logError });
    const saved = await repository.saveChat(chatInput());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const run: ChatRunRequest = {
      question: "A competing run",
      chatHistory: [],
      appendQuestion: true,
      contextPaths: [],
      includeActiveFile: false,
      includeContextDiagnostics: false,
      modelLabel: "Model",
    };
    const failure = new Error("Post-commit cleanup failed");
    const save = vi.spyOn(repository, "commitChatDocument");

    const after = vi.fn(async () => {
      await expect(manager.start(sessionId, run)).resolves.toEqual({ started: false });
      throw failure;
    });

    const result = await manager.rewriteSession(
      sessionId,
      async ({ chat, base }) => {
        const writes = save.mock.calls.length;
        manager.update(sessionId, { attachedContextPaths: ["Unsaved.md"] });
        await manager.save(sessionId);
        expect(save).toHaveBeenCalledTimes(writes);
        expect(
          await manager.editResearchPlan(sessionId, {
            researchId: "research",
            decisionId: "decision",
            expectedRevision: 1,
            branches: [],
          }),
        ).toMatchObject({ ok: false, message: expect.stringContaining("being rewritten") });
        expect(manager.canDeleteChat(saved.id)).toBe(false);
        await expect(manager.deleteChat(saved.id)).rejects.toThrow("cannot be deleted");
        return { chatId: chat.id, base, chat: { ...chat, attachedContextPaths: ["Committed.md"] } };
      },
      after,
    );

    expect(after).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ attachedContextPaths: ["Committed.md"] }),
    );
    expect(logError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(result).toMatchObject({ ok: true });
    expect(manager.canDeleteChat(saved.id)).toBe(true);
    const afterNoChange = vi.fn();
    await expect(
      manager.rewriteSession(sessionId, () => null, afterNoChange),
    ).resolves.toMatchObject({
      ok: true,
    });
    expect(afterNoChange).not.toHaveBeenCalled();
  });
});
