import {
  DIRECT_PAGE_READING,
  INDEXED_PAGE_READING,
  WEB_LOAD_TOOL,
  type PageReadingTools,
} from "@core/agent/toolNames";
import { MAX_RESEARCH_BRANCH_TASK_CHARS } from "../subAgent/validation";
import { branchLanguageInstruction, MAX_LANGUAGE_TAG_CHARS } from "./researchLanguage";

export const MAX_COMPOSED_BRANCH_TASK_CHARS = MAX_RESEARCH_BRANCH_TASK_CHARS - 1_024;

const SWALLOWING_ENDING = /(?:[:=]|\b(?:bearer|basic|token|digest))$/i;

function sourceReadingInstruction({ open, find, read }: PageReadingTools): string {
  const loads = open === WEB_LOAD_TOOL;
  return (
    `${loads ? "Load" : "Open"} every web page you cite with ${open} and read every note you cite before citing it. ` +
    `${loads ? "A load returns quotes picked for the question:" : "When a page comes back without its full text,"} search the pages with ${find} and read around a passage with ${read}. ` +
    "Cite only text you have read, and say a page was not read only when a tool returned an error for it."
  );
}

export const SOURCE_READING_INSTRUCTION = sourceReadingInstruction(DIRECT_PAGE_READING);
export const INDEXED_SOURCE_READING_INSTRUCTION = sourceReadingInstruction(INDEXED_PAGE_READING);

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
export function branchTaskText(task: string, language: string, pageIndex = false): string {
  const reading = pageIndex ? INDEXED_SOURCE_READING_INSTRUCTION : SOURCE_READING_INSTRUCTION;
  return `${task}\n\n${reading}\n\n${branchLanguageInstruction(language)}`;
}

export const BRANCH_TASK_WRAPPER_CHARS = branchTaskText(
  "",
  "x".repeat(MAX_LANGUAGE_TAG_CHARS),
).length;
