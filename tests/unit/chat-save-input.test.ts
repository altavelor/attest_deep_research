import { chatSaveInput } from "@application/use-cases/chat/chatSaveInput";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { emptyJournal, type ChatDiagnosticJournal } from "@core/diagnosticsJournal";

it("infers a title for a new session and omits it for a stored chat", () => {
  const idle = createIdleSessionState("session-1", {
    chatModelProfileId: "profile",
    searchMode: "indexOnly",
  });
  idle.messages = [
    { role: "user", content: "First question?", createdAt: "2026-12-07T10:00:00.000Z" },
  ];

  expect(chatSaveInput(idle, false).title).toBe("First question?");
  expect(chatSaveInput({ ...idle, chatId: "chat-1" }, false)).not.toHaveProperty("title");
});

it("hands the journal to storage only with diagnostics kept and something recorded", () => {
  const idle = createIdleSessionState("session-1", {
    chatModelProfileId: "profile",
    searchMode: "indexOnly",
  });
  const recorded: ChatDiagnosticJournal = {
    entries: [
      {
        kind: "history.compacted",
        at: "2026-12-07T10:00:00.000Z",
        compactedCount: 3,
        automatic: false,
      },
    ],
    omitted: 0,
  };
  const journalOf = (diagnosticJournal: ChatDiagnosticJournal, persistDiagnostics: boolean) =>
    chatSaveInput({ ...idle, diagnosticJournal }, persistDiagnostics).diagnosticJournal;

  expect(journalOf(recorded, true)).toBe(recorded);
  expect(journalOf({ entries: [], omitted: 2 }, true)).toEqual({ entries: [], omitted: 2 });
  expect(journalOf(recorded, false)).toBeUndefined();
  expect(journalOf(emptyJournal(), true)).toBeUndefined();
});
