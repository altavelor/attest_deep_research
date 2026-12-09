import {
  MAX_PROMPT_INPUT_CHARS,
  MAX_PROMPT_INPUT_MESSAGES,
  MAX_PROMPT_SYSTEM_CHARS,
  type PromptHistoryMark,
  type PromptInputMessage,
  type PromptPart,
  type PromptRole,
  type PromptSectionMark,
  type PromptText,
  type RunPromptSnapshot,
} from "./diagnosticsPromptTypes";

/** Joins the non-empty parts with the separator and marks where each part starts, so the separator ends the preceding section. */
export function joinPromptParts(
  parts: readonly PromptPart[],
  separator: string,
): { text: string; sections: PromptSectionMark[] } {
  const sections: PromptSectionMark[] = [];
  let text = "";
  for (const part of parts.filter((candidate) => candidate.text !== "")) {
    if (sections.length > 0) text += separator;
    sections.push({ id: part.id, start: text.length });
    text += part.text;
  }
  return { text, sections };
}

/** Cuts a prompt text to the limit and records how many of its `chars` the cut removed. Section marks at or beyond the cut are dropped, and an empty list is omitted. */
export function capPromptText(
  text: string,
  chars: number,
  limit: number,
  sections?: readonly PromptSectionMark[],
): PromptText {
  const kept = text.slice(0, limit);
  const truncatedChars = chars - kept.length;
  const capped: PromptText =
    truncatedChars > 0 ? { text: kept, chars, truncatedChars } : { text: kept, chars };
  const keptSections = sections?.filter((mark) => mark.start < kept.length) ?? [];
  if (keptSections.length > 0) capped.sections = keptSections;
  return capped;
}

/** Keeps the first input messages and lets them share one character budget in order, so a message that finds it spent keeps its role and `chars` with an empty text. */
export function capPromptInput(
  messages: ReadonlyArray<{
    role: PromptRole;
    text: string;
    chars: number;
    sections?: readonly PromptSectionMark[];
  }>,
): PromptInputMessage[] {
  let budget = MAX_PROMPT_INPUT_CHARS;
  return messages.slice(0, MAX_PROMPT_INPUT_MESSAGES).map((message) => {
    const capped = capPromptText(message.text, message.chars, budget, message.sections);
    budget -= capped.text.length;
    return { role: message.role, ...capped };
  });
}

/** Builds the stored prompt of one run from its system text, its history mark and the input messages of its own turn, applying the stored size caps and carrying the section marks of the kept text. */
export function snapshotRunPrompt(parts: {
  system?: string;
  systemSections?: readonly PromptSectionMark[];
  history?: PromptHistoryMark;
  input: ReadonlyArray<{
    role: PromptRole;
    content: string;
    sections?: readonly PromptSectionMark[];
  }>;
}): RunPromptSnapshot {
  return {
    system:
      parts.system === undefined
        ? null
        : capPromptText(
            parts.system,
            parts.system.length,
            MAX_PROMPT_SYSTEM_CHARS,
            parts.systemSections,
          ),
    history: parts.history ?? null,
    input: capPromptInput(
      parts.input.map(({ role, content, sections }) => ({
        role,
        text: content,
        chars: content.length,
        sections,
      })),
    ),
  };
}
