import {
  SETTINGS_FIELDS,
  type SettingsField,
  type SettingsValues,
} from "./diagnosticsSettingsTypes";

export interface JournalBaselineEntry {
  kind: "baseline";
  at: string;
  values: SettingsValues;
}

export interface JournalSettingsEntry {
  kind: "settings.changed";
  at: string;
  field: SettingsField;
  from: string | null;
  to: string | null;
  during?: string;
}

export interface JournalCompactionEntry {
  kind: "history.compacted";
  at: string;
  compactedCount: number;
  automatic: boolean;
}

export type JournalEntry = JournalBaselineEntry | JournalSettingsEntry | JournalCompactionEntry;

export interface ChatDiagnosticJournal {
  entries: JournalEntry[];
  omitted: number;
}

export interface SettingsDelta {
  field: SettingsField;
  from: string | null;
  to: string | null;
}

export const MAX_JOURNAL_ENTRIES = 500;

/** Returns a journal with no entries and nothing omitted. */
export function emptyJournal(): ChatDiagnosticJournal {
  return { entries: [], omitted: 0 };
}

/**
 * Returns a new journal with the entries appended and the input left untouched. Past
 * `MAX_JOURNAL_ENTRIES` it keeps a leading baseline and the newest entries, and counts
 * the dropped ones in `omitted`.
 */
export function appendJournalEntries(
  journal: ChatDiagnosticJournal,
  entries: readonly JournalEntry[],
): ChatDiagnosticJournal {
  const all = [...journal.entries, ...entries];
  const excess = all.length - MAX_JOURNAL_ENTRIES;
  if (excess <= 0) return { entries: all, omitted: journal.omitted };
  const head = all[0].kind === "baseline" ? [all[0]] : [];
  return {
    entries: [...head, ...all.slice(head.length + excess)],
    omitted: Math.min(Number.MAX_SAFE_INTEGER, journal.omitted + excess),
  };
}

/** Lists the settings whose resolved value differs, in `SETTINGS_FIELDS` order, with `null` for a missing side. */
export function diffSettings(previous: SettingsValues, next: SettingsValues): SettingsDelta[] {
  return SETTINGS_FIELDS.filter((field) => previous[field] !== next[field]).map((field) => ({
    field,
    from: previous[field] ?? null,
    to: next[field] ?? null,
  }));
}
