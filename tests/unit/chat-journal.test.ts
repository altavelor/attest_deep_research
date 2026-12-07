import { createIdleSessionState, type ChatSessionState } from "@application/use-cases/chat";
import { recordCompaction, recordSettingsChange } from "@application/use-cases/chat/chatJournal";
import { settingsValues } from "@core/chat/diagnosticsSettings";
import type { SavedChatSettings } from "@core/chat/savedChat";

const settings: SavedChatSettings = {
  chatModelProfileId: "model-a",
  searchMode: "indexOnly",
  thinkingLevel: "conservative",
};

const first = new Date("2026-12-07T10:00:00.000Z");
const second = new Date("2026-12-07T10:05:00.000Z");

function chatWithTurn(): ChatSessionState {
  const state = createIdleSessionState("session-1", settings);
  state.messages = [{ role: "user", content: "Question?", createdAt: first.toISOString() }];
  return state;
}

function change(state: ChatSessionState, patch: Partial<SavedChatSettings>, at: Date): void {
  const previous = state.chatSettings;
  state.chatSettings = { ...previous, ...patch };
  recordSettingsChange(state, previous, at);
}

it("writes one baseline of the earlier settings, then one entry per change marked with the active run", () => {
  const state = chatWithTurn();
  state.activeRunId = "run-7";

  change(state, { chatModelProfileId: "model-b", thinkingLevel: "thorough" }, first);
  state.activeRunId = null;
  change(state, { searchMode: "webOnly" }, second);

  expect(state.diagnosticJournal).toEqual({
    entries: [
      { kind: "baseline", at: first.toISOString(), values: settingsValues(settings) },
      {
        kind: "settings.changed",
        at: first.toISOString(),
        field: "chatModelProfileId",
        from: "model-a",
        to: "model-b",
        during: "run-7",
      },
      {
        kind: "settings.changed",
        at: first.toISOString(),
        field: "thinkingLevel",
        from: "conservative",
        to: "thorough",
        during: "run-7",
      },
      {
        kind: "settings.changed",
        at: second.toISOString(),
        field: "searchMode",
        from: "indexOnly",
        to: "webOnly",
      },
    ],
    omitted: 0,
  });
});

it("records nothing for an empty chat or for a value that resolves the same", () => {
  const empty = createIdleSessionState("session-1", settings);
  const withTurn = chatWithTurn();

  change(empty, { thinkingLevel: "thorough" }, first);
  change(withTurn, { contextMode: "include", researchMode: "instant" }, first);

  expect(empty.diagnosticJournal.entries).toEqual([]);
  expect(withTurn.diagnosticJournal.entries).toEqual([]);
});

it("journals a compaction after a baseline of the current settings without touching the earlier journal", () => {
  const state = chatWithTurn();
  recordCompaction(state, 4, true, first);
  const earlier = state.diagnosticJournal;
  const frozen = structuredClone(earlier);

  recordCompaction(state, 2, false, second);

  expect(earlier).toEqual(frozen);
  expect(state.diagnosticJournal.entries).toEqual([
    { kind: "baseline", at: first.toISOString(), values: settingsValues(settings) },
    { kind: "history.compacted", at: first.toISOString(), compactedCount: 4, automatic: true },
    { kind: "history.compacted", at: second.toISOString(), compactedCount: 2, automatic: false },
  ]);
});
