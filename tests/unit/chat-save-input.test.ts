import { chatSaveInput } from "@application/use-cases/chat/chatSaveInput";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { emptyJournal, type ChatDiagnosticJournal } from "@core/diagnosticsJournal";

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
