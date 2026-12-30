import { CHAT_SCHEMA_VERSION, parseSavedChat } from "@core/chat/savedChat";

it("drops a malformed or self-referencing fork origin without discarding the chat", () => {
  const saved = {
    schemaVersion: CHAT_SCHEMA_VERSION,
    id: "copy",
    title: "Copy",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [],
    lastAnswer: null,
    attachedContextPaths: [],
    chatSettings: { chatModelProfileId: "profile", searchMode: "none" },
  };

  for (const forkedFromChatId of ["../original", "COPY", 7]) {
    const chat = parseSavedChat({ ...saved, forkedFromChatId });
    expect(chat?.id).toBe(saved.id);
    expect(chat).not.toHaveProperty("forkedFromChatId");
  }
});
