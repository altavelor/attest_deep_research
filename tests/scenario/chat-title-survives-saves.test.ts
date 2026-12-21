import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";
import { chatInput, DOCUMENT_CHAT_SETTINGS } from "../support/chatDocuments";
import { createTestSessionManager } from "../support/chatSessions";
import { MemoryFileSystem } from "../support/memoryFileSystem";

it("infers a new chat title and preserves a rename when the open chat is saved again", async () => {
  const { manager, repository } = createTestSessionManager();
  const saved = await repository.saveChat(chatInput());
  expect(saved.title).toBe("Question?");

  const session = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  await repository.renameChat(saved.id, "My own title");
  manager.update(session.sessionId, {
    draft: "A follow-up",
    attachedContextPaths: ["Notes.md"],
  });
  await manager.save(session.sessionId);

  expect(await repository.loadChat(saved.id)).toMatchObject({
    title: "My own title",
    attachedContextPaths: ["Notes.md"],
  });
});

it("keeps a confirmed rename when a save queued before the chat was created reaches storage", async () => {
  const repository = new FileChatRepository({
    fileSystem: new MemoryFileSystem(),
    folder: "chats",
    createId: () => "chat-1",
  });
  const { manager } = createTestSessionManager({ repository });
  const session = manager.createSession(DOCUMENT_CHAT_SETTINGS);
  manager.update(session.sessionId, { messages: chatInput().messages });

  const firstSave = manager.save(session.sessionId);
  manager.update(session.sessionId, { attachedContextPaths: ["Notes.md"] });
  const queuedSave = manager.save(session.sessionId);
  const rename = repository.renameChat("chat-1", "My own title");
  const [, , renamed] = await Promise.all([firstSave, queuedSave, rename]);

  expect(renamed).toMatchObject({ title: "My own title", attachedContextPaths: [] });
  expect(await repository.loadChat("chat-1")).toMatchObject({
    title: "My own title",
    attachedContextPaths: ["Notes.md"],
  });
});
