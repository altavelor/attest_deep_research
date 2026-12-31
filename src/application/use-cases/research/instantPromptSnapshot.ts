import { joinPromptParts, snapshotRunPrompt } from "@core/diagnosticsPrompt";
import { withholdMcpText } from "@core/retrieval";
import type { PromptPart, RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import {
  buildResearchPromptParts,
  buildResearchSystemPromptParts,
  type BuildResearchPromptOptions,
  type ResearchSystemPromptOptions,
} from "@core/research";

/** Returns the blocks of the Instant system prompt, with the partial-results notice as a last block when one is given. */
export function instantSystemParts(
  options: ResearchSystemPromptOptions,
  fallbackNotice?: string,
): PromptPart[] {
  const parts = buildResearchSystemPromptParts(options);
  return fallbackNotice ? [...parts, { id: "fallback-notice", text: fallbackNotice }] : parts;
}

/**
 * Describes the prompt of an Instant run for the diagnostic report: the system text, the user
 * input rebuilt without the chat history, the section marks of both, and the size of the history
 * block it removed.
 */
export function snapshotInstantPrompt(
  options: BuildResearchPromptOptions,
  systemParts: readonly PromptPart[],
  prompt: string,
): RunPromptSnapshot {
  const historyMessages = options.chatHistory?.length ?? 0;
  const system = joinPromptParts(systemParts, "\n\n");
  const inputParts = buildResearchPromptParts({ ...options, chatHistory: [] });
  const withoutHistory = joinPromptParts(inputParts, "\n\n");
  const shown = joinPromptParts(
    inputParts.map((part) => ({ ...part, text: withholdMcpText(part.text) })),
    "\n\n",
  );
  return snapshotRunPrompt({
    system: system.text,
    systemSections: system.sections,
    ...(historyMessages > 0
      ? {
          history: { messages: historyMessages, chars: prompt.length - withoutHistory.text.length },
        }
      : {}),
    input: [{ role: "user", content: shown.text, sections: shown.sections }],
  });
}
