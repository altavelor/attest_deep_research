import type { ChatMessage, ChatToolCall, PageReadingTools } from "@core/agent";
import type { ContextAgingDiagnostics } from "@core/diagnostics";
import { ageToolResults, type AgingCall } from "@core/research";

const NEVER_AGED: AgingCall = { tool: "", round: Number.POSITIVE_INFINITY };

/**
 * Keeps the round of every tool call of a thinking run and replaces old search and fetch results
 * in its message history, remembering the originals. A round without tools restores the originals
 * and stops further aging, because the model cannot read an aged result back there.
 */
export class ThinkingContextAging {
  private readonly calls = new Map<string, AgingCall>();
  private readonly originals = new Map<number, ChatMessage>();
  private frozen = false;
  private passes = 0;
  private results = 0;
  private savedChars = 0;

  constructor(private readonly reading?: PageReadingTools) {}

  record(toolCalls: readonly ChatToolCall[], round: number): void {
    for (const call of toolCalls) {
      this.calls.set(call.id, this.calls.has(call.id) ? NEVER_AGED : { tool: call.name, round });
    }
  }

  apply(messages: ChatMessage[], round: number): void {
    if (this.frozen) return;
    const outcome = ageToolResults(messages, this.calls, {
      currentRound: round,
      ...(this.reading ? { reading: this.reading } : {}),
    });
    if (outcome.aged === 0) return;
    for (const { index, message } of outcome.replacements) {
      this.originals.set(index, messages[index]);
      messages[index] = message;
    }
    this.passes += 1;
    this.results += outcome.aged;
    this.savedChars += outcome.savedChars;
  }

  restoreAndFreeze(messages: ChatMessage[]): void {
    this.frozen = true;
    for (const [index, message] of this.originals) messages[index] = message;
    this.originals.clear();
  }

  get summary(): ContextAgingDiagnostics | undefined {
    return this.passes > 0
      ? { passes: this.passes, results: this.results, savedChars: this.savedChars }
      : undefined;
  }
}
