import { chatInput, DOCUMENT_CHAT_SETTINGS } from "../support/chatDocuments";
import { createTestSessionManager } from "../support/chatSessions";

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
