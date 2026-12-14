import { MAX_RESEARCH_BRANCH_TASK_CHARS } from "../subAgent/validation";
import { branchLanguageInstruction, MAX_LANGUAGE_TAG_CHARS } from "./researchLanguage";

export const MAX_COMPOSED_BRANCH_TASK_CHARS = MAX_RESEARCH_BRANCH_TASK_CHARS - 1_024;

const SWALLOWING_ENDING = /(?:[:=]|\b(?:bearer|basic|token|digest))$/i;

export const SOURCE_READING_INSTRUCTION =
  "Open every web page you cite with fetch_web_page and read every note you cite before citing it. " +
  "When a page comes back without its full text, search the pages with find_in_pages and read around a passage with read_page_range. " +
  "Cite only text you have read, and say a page was not read only when a tool returned an error for it.";

/**
 * Adds a closing period to a host-composed task part that ends with a colon, an equals sign or an
 * authorization scheme word. Without it the redaction of the composed task would swallow the first
 * word of the next part.
 */
export function closedTaskPart(part: string): string {
  const head = part.trimEnd();
  return SWALLOWING_ENDING.test(head) ? `${head}.` : part;
}

/**
 * Returns the task a branch runner receives: the work's task followed by the source-reading rule
 * and the instruction to write the findings in the research language.
 */
export function branchTaskText(task: string, language: string): string {
  return `${task}\n\n${SOURCE_READING_INSTRUCTION}\n\n${branchLanguageInstruction(language)}`;
}

export const BRANCH_TASK_WRAPPER_CHARS = branchTaskText(
  "",
  "x".repeat(MAX_LANGUAGE_TAG_CHARS),
).length;
