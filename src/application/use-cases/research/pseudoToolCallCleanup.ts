import { describeUnavailableTool } from "@core/agent";
import type { MessageParams } from "@core/i18n";
import { cutToolCalls, replyWithoutToolCalls } from "./sub-agent/leakedToolCallMarkup";

export type AnswerTranslate = (key: string, params?: MessageParams) => string;

const EMPTY_ANSWER_MESSAGE =
  "The model did not write an answer. Ask again or choose another model.";

/** Returns the notice that the model wrote no answer, localized when a translator is supplied. */
export function emptyAnswerNotice(translate?: AnswerTranslate): string {
  return translate ? translate("chat.answer.empty") : EMPTY_ANSWER_MESSAGE;
}

/**
 * Cuts leaked tool-call markup from an answer; an answer that is little else becomes the notice
 * that no answer was written.
 */
export function replaceLeakedToolCall(answerText: string, translate?: AnswerTranslate): string {
  const reply = replyWithoutToolCalls(answerText);
  if (reply !== null) return reply;
  return emptyAnswerNotice(translate);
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
  const stripped = cutToolCalls(answerText, answerText.length);
  const tool = stripped.toolNames[0];
  if (tool === undefined) return replaceLeakedToolCall(answerText, translate);
  const description = describeUnavailableTool(tool, { reason });
  const notice = translate
    ? translate(description.userMessageKey, description.params)
    : description.modelMessage;
  return stripped.text ? `${stripped.text}\n\n${notice}` : notice;
}
