import { splitBranchTask } from "./deepResearch/taskParts";
import type { ResearchChatHistoryMessage } from "./prompts";

export const MAX_PAGE_QUESTION_CHARS = 2_000;

const SEPARATOR = "\n\n";
const ASKING_PARTS: ReadonlySet<string> = new Set([
  "task",
  "objectives",
  "expected-output",
  "hypothesis",
]);

/**
 * Returns the question loaded pages are read for in a chat turn: its user message, preceded by the
 * previous one as far as the limit allows.
 */
export function turnPageQuestion(
  question: string,
  history: readonly ResearchChatHistoryMessage[] = [],
): string {
  const current = bounded(question.trim(), MAX_PAGE_QUESTION_CHARS);
  const previous = [...history].reverse().find((message) => message.role === "user");
  const room = MAX_PAGE_QUESTION_CHARS - current.length - SEPARATOR.length;
  const before = previous && room > 0 ? bounded(previous.content.trim(), room) : "";
  return before ? `${before}${SEPARATOR}${current}` : current;
}

/**
 * Returns the question loaded pages are read for in a delegated run: its task, without the
 * instructions and handed-over results the host composed around the task of a research branch.
 */
export function delegatedPageQuestion(task: string): string {
  const parts = splitBranchTask(task, task);
  const asked = parts.length
    ? parts
        .filter((part) => ASKING_PARTS.has(part.kind))
        .map((part) => part.text.trim())
        .join(SEPARATOR)
    : task.trim();
  return bounded(asked, MAX_PAGE_QUESTION_CHARS);
}

function bounded(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, "");
}
