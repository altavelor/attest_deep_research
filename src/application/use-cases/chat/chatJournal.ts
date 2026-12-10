import { settingsValues } from "@core/chat/diagnosticsSettings";
import type { SavedChatSettings } from "@core/chat/savedChat";
import {
  appendJournalEntries,
  diffSettings,
  type JournalEntry,
  type JournalSettingsEntry,
} from "@core/diagnosticsJournal";
import type { ChatSessionState } from "./chatSessionTypes";

/** Adds a baseline of the given settings unless the session journal already has one. */
export function ensureBaseline(
  state: ChatSessionState,
  settings: SavedChatSettings,
  at: Date,
): void {
  if (state.diagnosticJournal.entries.some((entry) => entry.kind === "baseline")) return;
  append(state, [{ kind: "baseline", at: at.toISOString(), values: settingsValues(settings) }]);
}

/**
 * Journals each setting that differs between `previous` and the session's current settings,
 * marked with the active run. An empty chat or an unchanged resolved value records nothing.
 */
export function recordSettingsChange(
  state: ChatSessionState,
  previous: SavedChatSettings,
  at: Date,
): void {
  if (state.messages.length === 0) return;
  const deltas = diffSettings(settingsValues(previous), settingsValues(state.chatSettings));
  if (deltas.length === 0) return;
  ensureBaseline(state, previous, at);
  const stamp = at.toISOString();
  const during = state.activeRunId;
  const entries = deltas.map((delta): JournalSettingsEntry => ({
    kind: "settings.changed",
    at: stamp,
    ...delta,
    ...(during !== null ? { during } : {}),
  }));
  append(state, entries);
}

/** Journals a history compaction after the baseline of the session's current settings. */
export function recordCompaction(
  state: ChatSessionState,
  compactedCount: number,
  automatic: boolean,
  at: Date,
): void {
  ensureBaseline(state, state.chatSettings, at);
  append(state, [{ kind: "history.compacted", at: at.toISOString(), compactedCount, automatic }]);
}

function append(state: ChatSessionState, entries: readonly JournalEntry[]): void {
  state.diagnosticJournal = appendJournalEntries(state.diagnosticJournal, entries);
}
