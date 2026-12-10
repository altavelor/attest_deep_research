import { ChatDisplayMessage } from "@core/conversation";
import type {
  ChatDiagnosticJournal,
  JournalEntry,
  JournalSettingsEntry,
} from "@core/diagnosticsJournal";
import type { SettingsValues } from "@core/diagnosticsSettingsTypes";
import { redactSensitiveText } from "@shared";
import { CompactionItem, SettingChange, StreamItem, TurnItem } from "./types";

export interface MergedStream {
  stream: StreamItem[];
  recordedFrom: string | null;
}

type StreamEvent = JournalEntry | CompactionItem;

/**
 * Merges the turns with the journal by time, journal entries first when the times are equal.
 * A settings change made during a run of the chat moves into that run's turn; consecutive
 * changes with nothing between them form one item.
 */
export function mergeStream(
  turns: readonly TurnItem[],
  journal: ChatDiagnosticJournal | undefined,
  messages: readonly ChatDisplayMessage[],
): MergedStream {
  const events = timeOrdered(eventsOf(journal?.entries ?? [], messages));
  const turnOfRun = turnsByRunId(turns);
  const stream: StreamItem[] = [];
  let recordedFrom: string | null = null;
  let next = 0;
  const emitUntil = (at: string | null) => {
    for (; next < events.length && (at === null || events[next].at <= at); next++) {
      const event = events[next];
      if (event.kind === "baseline") recordedFrom ??= redactSensitiveText(event.at);
      const owner = event.kind === "settings.changed" ? turnOfRun.get(event.during ?? "") : null;
      if (owner) owner.during.push(settingChange(event as JournalSettingsEntry));
      else appendEvent(stream, event);
    }
  };
  for (const turn of turns) {
    emitUntil(turn.at);
    stream.push(turn);
  }
  emitUntil(null);
  return { stream, recordedFrom };
}

function eventsOf(
  entries: readonly JournalEntry[],
  messages: readonly ChatDisplayMessage[],
): StreamEvent[] {
  if (entries.some((entry) => entry.kind === "history.compacted")) return [...entries];
  const marker = messages.find((message) => message.kind === "compact-summary");
  if (!marker) return [...entries];
  const compactedCount = messages.filter(
    (message) => message.compacted === true && message.kind !== "compact-summary",
  ).length;
  return [
    ...entries,
    {
      kind: "compaction",
      at: marker.createdAt,
      compactedCount,
      automatic: false,
      fromMarker: true,
    },
  ];
}

function timeOrdered(events: StreamEvent[]): StreamEvent[] {
  return events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

function turnsByRunId(turns: readonly TurnItem[]): Map<string, TurnItem> {
  const owners = new Map<string, TurnItem>();
  for (const turn of turns) {
    for (const flow of turn.flows) {
      if (flow.stats.runId) owners.set(flow.stats.runId, turn);
    }
  }
  return owners;
}

function appendEvent(stream: StreamItem[], event: StreamEvent): void {
  const at = redactSensitiveText(event.at);
  if (event.kind === "compaction") {
    stream.push({ ...event, at });
  } else if (event.kind === "history.compacted") {
    const { compactedCount, automatic } = event;
    stream.push({ kind: "compaction", at, compactedCount, automatic, fromMarker: false });
  } else if (event.kind === "baseline") {
    stream.push({ kind: "baseline", at, values: redactedValues(event.values) });
  } else {
    const previous = stream.at(-1);
    if (previous?.kind === "settings") previous.changes.push(settingChange(event));
    else stream.push({ kind: "settings", at, changes: [settingChange(event)] });
  }
}

function settingChange({ field, from, to, during }: JournalSettingsEntry): SettingChange {
  return {
    field,
    from: redactedValue(from),
    to: redactedValue(to),
    ...(during !== undefined ? { during: redactSensitiveText(during) } : {}),
  };
}

function redactedValues(values: SettingsValues): SettingsValues {
  const redacted: SettingsValues = {};
  for (const [field, value] of Object.entries(values) as [keyof SettingsValues, string][]) {
    redacted[field] = redactSensitiveText(value);
  }
  return redacted;
}

function redactedValue(value: string | null): string | null {
  return value === null ? null : redactSensitiveText(value);
}
