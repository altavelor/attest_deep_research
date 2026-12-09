import {
  MAX_PROMPT_INPUT_CHARS,
  MAX_PROMPT_INPUT_MESSAGES,
  MAX_PROMPT_SYSTEM_CHARS,
  type PromptHistoryMark,
  type PromptInputMessage,
  type PromptRole,
  type PromptText,
  type RunPromptSnapshot,
} from "./diagnosticsPromptTypes";

/** Cuts a prompt text to the limit and records how many of its `chars` the cut removed. */
export function capPromptText(text: string, chars: number, limit: number): PromptText {
  const kept = text.slice(0, limit);
  const truncatedChars = chars - kept.length;
  return truncatedChars > 0 ? { text: kept, chars, truncatedChars } : { text: kept, chars };
}

/** Keeps the first input messages and lets them share one character budget in order, so a message that finds it spent keeps its role and `chars` with an empty text. */
export function capPromptInput(
  messages: ReadonlyArray<{ role: PromptRole; text: string; chars: number }>,
): PromptInputMessage[] {
  let budget = MAX_PROMPT_INPUT_CHARS;
  return messages.slice(0, MAX_PROMPT_INPUT_MESSAGES).map((message) => {
    const capped = capPromptText(message.text, message.chars, budget);
    budget -= capped.text.length;
    return { role: message.role, ...capped };
  });
}

/** Builds the stored prompt of one run from its system text, its history mark and the input messages of its own turn, applying the stored size caps. */
export function snapshotRunPrompt(parts: {
  system?: string;
  history?: PromptHistoryMark;
  input: ReadonlyArray<{ role: PromptRole; content: string }>;
}): RunPromptSnapshot {
  return {
    system:
      parts.system === undefined
        ? null
        : capPromptText(parts.system, parts.system.length, MAX_PROMPT_SYSTEM_CHARS),
    history: parts.history ?? null,
    input: capPromptInput(
      parts.input.map(({ role, content }) => ({ role, text: content, chars: content.length })),
    ),
  };
}
