import type { ChatMessage, ChatToolCall } from "@core/agent";
import type { ContextAgingDiagnostics } from "@core/diagnostics";
import { ageToolResults, type AgingCall } from "@core/research";

/**
 * Keeps the round of every tool call of a thinking run and replaces old search and fetch results
 * in its message history. Counters of the passes made are reported in the run diagnostics.
 */
export class ThinkingContextAging {
  private readonly calls = new Map<string, AgingCall>();
  private passes = 0;
  private results = 0;
  private savedChars = 0;

  record(toolCalls: readonly ChatToolCall[], round: number): void {
    for (const call of toolCalls) this.calls.set(call.id, { tool: call.name, round });
  }

  apply(messages: ChatMessage[], round: number): void {
    const outcome = ageToolResults(messages, this.calls, { currentRound: round });
    if (outcome.aged === 0) return;
    for (const { index, message } of outcome.replacements) messages[index] = message;
    this.passes += 1;
    this.results += outcome.aged;
    this.savedChars += outcome.savedChars;
  }

  get summary(): ContextAgingDiagnostics | undefined {
    return this.passes > 0
      ? { passes: this.passes, results: this.results, savedChars: this.savedChars }
      : undefined;
  }
}
