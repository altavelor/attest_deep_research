import { ChatDisplayMessage } from "@core/conversation";
import type { ChatDiagnosticJournal } from "@core/diagnosticsJournal";
import { redactSensitiveText } from "@shared";
import { chatStats, repeatedProblems } from "./stats";
import { applyPrompts } from "./prompts";
import { mergeStream } from "./stream";
import { collectTurns } from "./turns";
import { ChatDiagnosticReport } from "./types";

export interface ChatReportInput {
  title: string;
  messages: readonly ChatDisplayMessage[];
  journal: ChatDiagnosticJournal | undefined;
  running: boolean;
}

/**
 * Builds the diagnostic report of a whole chat: its totals, the turns that saved no
 * diagnostics, the problems repeated across turns and one time-ordered stream of turns,
 * settings changes and compactions, with each system prompt once and the prompt change of each turn. Chat-level texts are redacted; each run flow is redacted once.
 */
export function buildChatDiagnosticReport(input: ChatReportInput): ChatDiagnosticReport {
  const turns = collectTurns(input.messages, input.running);
  const {
    turns: items,
    systemPrompts,
    turnsWithoutPrompt,
  } = applyPrompts(turns.map((turn) => turn.item));
  const { stream, recordedFrom } = mergeStream(items, input.journal, input.messages);
  return {
    schemaVersion: 1,
    title: redactSensitiveText(input.title),
    stats: chatStats(items, stream),
    coverage: {
      turnsWithoutDiagnostics: items
        .filter((turn) => turn.status === "no-diagnostics")
        .map((turn) => turn.number),
      recordedFrom,
      journalOmitted: input.journal?.omitted ?? 0,
      turnsWithoutPrompt,
    },
    systemPrompts,
    repeated: repeatedProblems(turns),
    stream,
  };
}
