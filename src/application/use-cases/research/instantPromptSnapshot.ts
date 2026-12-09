import { snapshotRunPrompt } from "@core/diagnosticsPrompt";
import type { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import { buildResearchPrompt, type BuildResearchPromptOptions } from "@core/research";

/**
 * Describes the prompt of an Instant run for the diagnostic report: the system text, the user
 * input rebuilt without the chat history, and the size of the history block it removed.
 */
export function snapshotInstantPrompt(
  options: BuildResearchPromptOptions,
  system: string,
  prompt: string,
): RunPromptSnapshot {
  const historyMessages = options.chatHistory?.length ?? 0;
  const withoutHistory = buildResearchPrompt({ ...options, chatHistory: [] });
  return snapshotRunPrompt({
    system,
    ...(historyMessages > 0
      ? { history: { messages: historyMessages, chars: prompt.length - withoutHistory.length } }
      : {}),
    input: [{ role: "user", content: withoutHistory }],
  });
}
