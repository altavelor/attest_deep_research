import { describe, expect, it, vi } from "vitest";

import type { ChatRunRequest } from "@application/use-cases/chat";
import { chatInput, DOCUMENT_CHAT_SETTINGS, subAgentSection } from "../support/chatDocuments";
import { createTestSessionManager } from "../support/chatSessions";
import { realSubAgentChat } from "../support/chatSubAgentWiring";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { deferred } from "../support/subAgentSessions";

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

  it("keeps the committed state when the rewrite cannot be reloaded", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(
      chatInput({
        messages: [
          ...chatInput().messages,
          { role: "user", content: "Last question", createdAt: "2026-10-26T10:01:00.000Z" },
        ],
      }),
    );
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const after = vi.fn();

    const outcome = await manager.rewriteSession(
      sessionId,
      ({ chat, base }) => {
        vi.spyOn(repository, "loadChat").mockRejectedValueOnce(new Error("Reload failed"));
        return { chatId: chat.id, base, chat: { ...chat, messages: chat.messages.slice(0, -1) } };
      },
      after,
    );

    expect(outcome).toMatchObject({ ok: true, chat: { messages: chatInput().messages } });
    if (!outcome.ok) throw new Error("Expected a successful rewrite");
    expect(after).toHaveBeenCalledExactlyOnceWith(outcome.chat);
    expect(manager.getSession(sessionId)?.messages.map((message) => message.content)).toEqual([
      "Question?",
    ]);
    await manager.save(sessionId);
    expect(
      (await repository.loadChat(saved.id))?.messages.map((message) => message.content),
    ).toEqual(["Question?"]);
  });

  it("refuses a rewrite targeting a different chat", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(chatInput());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const other = await repository.saveChat(chatInput({ id: "other-chat", title: "Other chat" }));
    const { chat, base } = (await repository.loadChatDocument(other.id))!;

    const outcome = await manager.rewriteSession(sessionId, () => ({
      chatId: other.id,
      base,
      chat: { ...chat, attachedContextPaths: ["Other.md"] },
    }));

    expect(outcome).toMatchObject({ ok: false, error: expect.any(Error) });
    expect((await repository.loadChat(other.id))?.attachedContextPaths).toEqual([]);
  });

  it("refuses a rewrite based on a later document than the one supplied", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(chatInput());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);

    const outcome = await manager.rewriteSession(sessionId, async ({ chat }) => {
      await repository.saveChat({ ...chat, attachedContextPaths: ["Concurrent.md"] });
      const { base } = (await repository.loadChatDocument(chat.id))!;
      return { chatId: chat.id, base, chat: { ...chat, attachedContextPaths: ["Rewrite.md"] } };
    });

    expect(outcome).toMatchObject({ ok: false, error: expect.any(Error) });
    expect((await repository.loadChat(saved.id))?.attachedContextPaths).toEqual(["Concurrent.md"]);
  });

  it("drops a pending rewrite when the session manager is disposed", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(chatInput());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const entered = deferred<void>();
    const release = deferred<void>();
    const after = vi.fn();
    const rewriting = manager.rewriteSession(
      sessionId,
      async ({ chat, base }) => {
        entered.resolve();
        await release.promise;
        return { chatId: chat.id, base, chat: { ...chat, messages: [] } };
      },
      after,
    );

    await entered.promise;
    await manager.dispose();
    release.resolve();

    expect(await rewriting).toEqual({ ok: false, refusal: "missing" });
    expect((await repository.loadChat(saved.id))?.messages).toMatchObject(saved.messages);
    expect(manager.getSession(sessionId)).toBeUndefined();
    expect(after).not.toHaveBeenCalled();
  });

  it("runs the hook after a dispatched commit completes during disposal", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(chatInput());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const entered = deferred<void>();
    const release = deferred<void>();
    const commit = repository.commitChatDocument.bind(repository);
    const after = vi.fn();

    const rewriting = manager.rewriteSession(
      sessionId,
      ({ chat, base }) => {
        vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
          entered.resolve();
          await release.promise;
          return commit(change);
        });
        return { chatId: chat.id, base, chat: { ...chat, messages: [] } };
      },
      after,
    );

    await entered.promise;
    await manager.dispose();
    release.resolve();

    const outcome = await rewriting;
    expect(outcome).toMatchObject({ ok: true, chat: { id: saved.id, messages: [] } });
    expect((await repository.loadChat(saved.id))?.messages).toEqual([]);
    expect(after).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: saved.id, messages: [] }),
    );
    expect(manager.getSession(sessionId)).toBeUndefined();
  });

  it("preserves concurrent rename and read changes when the rewrite carries the old values", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(chatInput({ unreadCompletion: true }));
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);

    const outcome = await manager.rewriteSession(sessionId, async ({ chat, base }) => {
      await repository.renameChat(saved.id, "Renamed during rewrite");
      await manager.markViewed(sessionId);
      return { chatId: chat.id, base, chat: { ...chat, attachedContextPaths: ["Rewritten.md"] } };
    });

    expect(outcome).toMatchObject({
      ok: true,
      chat: {
        title: "Renamed during rewrite",
        unreadCompletion: false,
        attachedContextPaths: ["Rewritten.md"],
      },
    });
    expect(manager.getSession(sessionId)?.unreadCompletion).toBe(false);
  });

  it("saves metadata the rewrite intentionally changes", async () => {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(chatInput());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);

    const outcome = await manager.rewriteSession(sessionId, async ({ chat, base }) => {
      await repository.renameChat(saved.id, "Concurrent title");
      return {
        chatId: chat.id,
        base,
        chat: { ...chat, title: "Explicit rewrite title", unreadCompletion: true },
      };
    });

    expect(outcome).toMatchObject({
      ok: true,
      chat: { title: "Explicit rewrite title", unreadCompletion: true },
    });
  });

  it("runs the hook and notifies other subscribers when a rewrite subscriber throws", async () => {
    const logError = vi.fn();
    const { manager, repository } = createTestSessionManager({ logError });
    const saved = await repository.saveChat(chatInput());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const listenerError = new Error("Listener failed");
    manager.subscribe(({ kind }) => {
      if (kind === "messages") throw listenerError;
    });
    const kinds: string[] = [];
    manager.subscribe(({ kind }) => kinds.push(kind));
    const after = vi.fn();

    const outcome = await manager.rewriteSession(
      sessionId,
      ({ chat, base }) => ({ chatId: chat.id, base, chat: { ...chat, messages: [] } }),
      after,
    );

    expect(outcome).toMatchObject({ ok: true, chat: { messages: [] } });
    expect(kinds).toEqual(["messages", "status", "sub-agents"]);
    expect(logError).toHaveBeenCalledExactlyOnceWith(listenerError);
    expect(after).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ messages: [] }));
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
