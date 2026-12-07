import { ChatDisplayMessage } from "@core/conversation";
import { ContextDiagnostics, RunDiagnostics } from "@core/diagnostics";
import type {
  ChatDiagnosticJournal,
  JournalEntry,
  JournalSettingsEntry,
} from "@core/diagnosticsJournal";
import type { SettingsField } from "@core/diagnosticsSettingsTypes";
import { buildChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/build";
import { ChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/types";
import { isoAt, minimalDiagnostics } from "./diagnosticReport";

/** Builds the saved diagnostics of a finished instant run, free of problems unless the given run and diagnostics fields add some. */
export function finishedRun(
  run: Partial<RunDiagnostics> = {},
  overrides: Partial<ContextDiagnostics> = {},
): ContextDiagnostics {
  return minimalDiagnostics({
    executionStrategy: "instant",
    ...overrides,
    run: {
      runId: "run-1",
      answerId: "a-1",
      status: "completed",
      startedAt: isoAt(0),
      durationMs: 1000,
      lastPhase: "answer",
      timeline: [],
      ...run,
    },
  });
}

/** Builds a user question sent at the given second. */
export function askedAt(seconds: number, content = `Question at ${seconds}`): ChatDisplayMessage {
  return { role: "user", content, createdAt: isoAt(seconds) };
}

/** Builds an assistant answer at the given second, carrying the given run diagnostics when any. */
export function answeredAt(
  seconds: number,
  diagnostics?: ContextDiagnostics,
  overrides: Partial<ChatDisplayMessage> = {},
): ChatDisplayMessage {
  return {
    role: "assistant",
    content: "Answer",
    createdAt: isoAt(seconds),
    ...(diagnostics ? { contextDiagnostics: diagnostics } : {}),
    ...overrides,
  };
}

/** Builds a journalled change of one setting at the given second, made during the given run when any. */
export function changedAt(
  seconds: number,
  field: SettingsField,
  from: string | null,
  to: string | null,
  during?: string,
): JournalSettingsEntry {
  return {
    kind: "settings.changed",
    at: isoAt(seconds),
    field,
    from,
    to,
    ...(during ? { during } : {}),
  };
}

/** Builds the chat report of the given messages and journal entries, titled "Chat". */
export function chatReportOf(
  messages: readonly ChatDisplayMessage[],
  entries: readonly JournalEntry[] = [],
  running = false,
): ChatDiagnosticReport {
  const journal: ChatDiagnosticJournal | undefined =
    entries.length > 0 ? { entries: [...entries], omitted: 0 } : undefined;
  return buildChatDiagnosticReport({ title: "Chat", messages, journal, running });
}
