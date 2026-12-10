import {
  ContextDiagnostics,
  PromptDeltaMessageDiagnostic,
  RoundPromptDeltaDiagnostic,
} from "@core/diagnostics";
import { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import { runPromptOf } from "./runData";

/** Derives the prompt of a Thinking run from its first round: the leading system message with the stored section marks, a history mark and the last user message that has content. The result goes through `runPromptOf`, so the stored size caps and the mark rules apply again. */
export function promptFromRounds(
  deltas: readonly RoundPromptDeltaDiagnostic[] | undefined,
  systemSections?: unknown,
): RunPromptSnapshot | null {
  const rows = deltas?.find((delta) => delta.round === 1)?.messages;
  if (!rows || rows.length === 0) return null;
  const system = rows[0].role === "system" ? rows[0] : null;
  const rest = system ? rows.slice(1) : rows;
  const inputIndex = lastQuestionIndex(rest);
  const history = rest.filter((_, index) => index !== inputIndex);
  return runPromptOf({
    system: system ? { ...promptTextOfRow(system), sections: systemSections } : null,
    history:
      history.length > 0
        ? { messages: history.length, chars: history.reduce((sum, row) => sum + row.chars, 0) }
        : null,
    input: inputIndex >= 0 ? [{ role: "user", ...promptTextOfRow(rest[inputIndex]) }] : [],
  });
}

function lastQuestionIndex(rows: readonly PromptDeltaMessageDiagnostic[]): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index].role === "user" && rows[index].content !== undefined) return index;
  }
  return -1;
}

function promptTextOfRow(row: PromptDeltaMessageDiagnostic): { text: string; chars: number } {
  return { text: row.content ?? "", chars: row.chars };
}

/** Returns a copy of the diagnostics whose round-1 prompt delta keeps each message's role, size and tool fields but not its text. Without a round 1 it returns the given object, and the given object is never changed. */
export function elideRoundOnePrompt(diagnostics: ContextDiagnostics): ContextDiagnostics {
  const thinking = diagnostics.thinking;
  if (!thinking?.promptDeltas?.some((delta) => delta.round === 1)) return diagnostics;
  return {
    ...diagnostics,
    thinking: {
      ...thinking,
      promptDeltas: thinking.promptDeltas.map((delta) =>
        delta.round === 1
          ? {
              ...delta,
              messages: delta.messages.map(
                ({ content: _content, truncatedChars: _truncatedChars, ...kept }) => kept,
              ),
            }
          : delta,
      ),
    },
  };
}
