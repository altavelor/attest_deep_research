import { CATALOGUE_TOOL_NAMES, describeUnavailableTool } from "@core/agent";
import type { MessageParams } from "@core/i18n";
import { stripPseudoToolCalls } from "@core/research";
import { looksLikeLeakedToolCall } from "./sub-agent/leakedToolCallMarkup";

export type AnswerTranslate = (key: string, params?: MessageParams) => string;

const EMPTY_ANSWER_MESSAGE =
  "The model did not write an answer. Ask again or choose another model.";

/** Replaces an answer that holds leaked tool-call markup with the notice that no answer was written. */
export function replaceLeakedToolCall(answerText: string, translate?: AnswerTranslate): string {
  if (!looksLikeLeakedToolCall(answerText)) return answerText;
  return translate ? translate("chat.answer.empty") : EMPTY_ANSWER_MESSAGE;
}

/**
 * Replaces pseudo tool-call markup in a tool-less answer with one notice line
 * naming the tool the model tried to call. The notice is localized when a
 * translator is supplied and falls back to the model-facing English text.
 */
export function cleanToollessAnswer(
  answerText: string,
  reason: "instant" | "no-tools",
  translate?: AnswerTranslate,
): string {
  const stripped = stripPseudoToolCalls(answerText, CATALOGUE_TOOL_NAMES);
  const tool = stripped.toolNames[0];
  if (tool === undefined) return answerText;
  const description = describeUnavailableTool(tool, { reason });
  const notice = translate
    ? translate(description.userMessageKey, description.params)
    : description.modelMessage;
  return stripped.text ? `${stripped.text}\n\n${notice}` : notice;
}
