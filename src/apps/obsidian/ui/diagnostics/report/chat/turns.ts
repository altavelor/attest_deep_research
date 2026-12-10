import { ChatDisplayMessage } from "@core/conversation";
import type { ContextDiagnostics } from "@core/diagnostics";
import { redactSensitiveText } from "@shared";
import { AttentionItem, attentionItems } from "../attention";
import { totalTokens } from "../totals";
import { RunFlow } from "../types";
import { buildRunFlow } from "./runFlow";
import { TurnItem, TurnStatus } from "./types";

export interface ChatTurn {
  item: TurnItem;
  attention: AttentionItem[];
}

interface OpenTurn {
  question: ChatDisplayMessage;
  saved: ContextDiagnostics[];
}

const MAX_QUESTION_CHARS = 200;
const FINAL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "replaced",
]);

/**
 * Splits the messages into turns, each opened by a user question and holding the flows of the
 * answers that follow it. The last turn of a chat with an active run counts as running, and only the
 * last flow of a turn leaves out the round-1 prompt text that the turn draws as its prompt.
 */
export function collectTurns(
  messages: readonly ChatDisplayMessage[],
  running: boolean,
): ChatTurn[] {
  const open: OpenTurn[] = [];
  for (const message of messages) {
    if (opensTurn(message)) open.push({ question: message, saved: [] });
    else if (message.role === "assistant" && message.contextDiagnostics) {
      open.at(-1)?.saved.push(message.contextDiagnostics);
    }
  }
  return open.map((turn, index) =>
    toChatTurn(turn, index + 1, running && index === open.length - 1),
  );
}

function opensTurn(message: ChatDisplayMessage): boolean {
  return message.role === "user" && (message.kind === undefined || message.kind === "message");
}

function toChatTurn({ question, saved }: OpenTurn, number: number, live: boolean): ChatTurn {
  const flows = saved.map((diagnostics, index) =>
    buildRunFlow(diagnostics, { elideRoundOne: index === saved.length - 1 }),
  );
  const attention = flows.flatMap((flow) => attentionItems(flow));
  const tokens = flows.map(totalTokens);
  const last = flows.at(-1);
  return {
    attention,
    item: {
      kind: "turn",
      number,
      at: redactSensitiveText(question.createdAt),
      question: redactSensitiveText(question.content).slice(0, MAX_QUESTION_CHARS),
      status: statusOf(last, live),
      durationMs: sum(flows.map((flow) => countOf(flow.stats.durationMs))),
      inputTokens: sum(tokens.map((total) => total?.inputTokens ?? 0)),
      outputTokens: sum(tokens.map((total) => total?.outputTokens ?? 0)),
      errors: attention.filter((item) => item.severity === "error").length,
      warnings: attention.filter((item) => item.severity === "warning").length,
      mode: last?.model.executionStrategy ?? null,
      model: last?.model.name || null,
      settings: last?.settings ?? null,
      during: [],
      prompt: null,
      flows,
    },
  };
}

function statusOf(last: RunFlow | undefined, live: boolean): TurnStatus {
  if (last && FINAL_STATUSES.has(last.stats.status)) return last.stats.status as TurnStatus;
  if (live) return "running";
  return last ? "interrupted" : "no-diagnostics";
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
