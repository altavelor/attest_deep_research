import {
  appendJournalEntries,
  type ChatDiagnosticJournal,
  type JournalEntry,
} from "@core/diagnosticsJournal";
import {
  MAX_SETTING_VALUE_CHARS,
  SETTINGS_FIELDS,
  type SettingsField,
  type SettingsValues,
} from "@core/diagnosticsSettingsTypes";

const MAX_AT_CHARS = 40;
const MAX_DURING_CHARS = 80;
const MAX_COMPACTED_COUNT = 1_000_000;
const SETTINGS_FIELD_SET: ReadonlySet<string> = new Set(SETTINGS_FIELDS);

/**
 * Reads the saved diagnostic journal as untrusted data, rebuilding every kept entry field by
 * field. A malformed entry is dropped and counted in `omitted`, and the cap of a live append
 * applies. A value of the wrong shape, or one that keeps nothing to report, yields undefined.
 */
export function parseDiagnosticJournal(value: unknown): ChatDiagnosticJournal | undefined {
  if (!isPlainRecord(value) || !Array.isArray(value.entries)) return undefined;
  const storedOmitted = value.omitted;
  if (!Number.isSafeInteger(storedOmitted) || (storedOmitted as number) < 0) return undefined;
  const kept: JournalEntry[] = [];
  for (const candidate of value.entries as unknown[]) {
    const entry = parseJournalEntry(candidate);
    if (entry) kept.push(entry);
  }
  const dropped = value.entries.length - kept.length;
  const omitted = Math.min(Number.MAX_SAFE_INTEGER, (storedOmitted as number) + dropped);
  const journal = appendJournalEntries({ entries: [], omitted }, kept);
  return journal.entries.length > 0 || journal.omitted > 0 ? journal : undefined;
}

function parseJournalEntry(value: unknown): JournalEntry | null {
  if (!isPlainRecord(value) || !isBoundedString(value.at, MAX_AT_CHARS)) return null;
  const at = value.at;
  if (value.kind === "baseline") {
    const values = parseSettingsValues(value.values);
    return values ? { kind: "baseline", at, values } : null;
  }
  if (value.kind === "settings.changed") {
    const { field, from, to, during } = value;
    if (!isSettingsField(field) || !isSettingValue(from) || !isSettingValue(to)) return null;
    if (during !== undefined && !isBoundedString(during, MAX_DURING_CHARS)) return null;
    return {
      kind: "settings.changed",
      at,
      field,
      from,
      to,
      ...(during !== undefined ? { during } : {}),
    };
  }
  if (value.kind === "history.compacted") {
    const { compactedCount, automatic } = value;
    if (!isCompactedCount(compactedCount) || typeof automatic !== "boolean") return null;
    return { kind: "history.compacted", at, compactedCount, automatic };
  }
  return null;
}

function parseSettingsValues(value: unknown): SettingsValues | null {
  if (!isPlainRecord(value)) return null;
  const values: SettingsValues = {};
  for (const key of Object.keys(value)) {
    const setting = value[key];
    if (!isSettingsField(key) || !isBoundedString(setting, MAX_SETTING_VALUE_CHARS)) return null;
    values[key] = setting;
  }
  return values;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.length <= maxChars;
}

function isSettingValue(value: unknown): value is string | null {
  return value === null || isBoundedString(value, MAX_SETTING_VALUE_CHARS);
}

function isSettingsField(value: unknown): value is SettingsField {
  return typeof value === "string" && SETTINGS_FIELD_SET.has(value);
}

function isCompactedCount(value: unknown): value is number {
  return (
    Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_COMPACTED_COUNT
  );
}
