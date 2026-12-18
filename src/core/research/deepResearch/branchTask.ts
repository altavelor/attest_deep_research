import {
  DIRECT_PAGE_READING,
  FIND_IN_PAGES_TOOL,
  INDEX_ADD_TOOL,
  INDEX_SEARCH_TOOL,
  INDEXED_PAGE_READING,
  READ_INDEX_CHUNK_TOOL,
  READ_PAGE_RANGE_TOOL,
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

export const MCP_INDEXED_SOURCE_READING_INSTRUCTION = `Read every note you cite before citing it. Search the results saved in this chat with ${INDEX_SEARCH_TOOL} and read around a passage with ${READ_INDEX_CHUNK_TOOL}; a long result is saved on its own and its call returns the head with "indexed": true, and ${INDEX_ADD_TOOL} saves one that was not. Cite only text you have read.`;
export const MCP_DIRECT_SOURCE_READING_INSTRUCTION = `Read every note you cite before citing it. A long result is saved on its own and its call returns the head with "indexed": true, and ${INDEX_ADD_TOOL} saves one that was not. Search the saved results with ${FIND_IN_PAGES_TOOL} and read around a passage with ${READ_PAGE_RANGE_TOOL}. Cite only text you have read.`;

/** How a run reads the pages it keeps: web pages through the chat index, or the results of MCP servers through the index or in memory. */
export type BranchPageReading = "indexed" | "mcp-indexed" | "mcp-direct";

const READING_INSTRUCTIONS: Record<BranchPageReading, string> = {
  indexed: INDEXED_SOURCE_READING_INSTRUCTION,
  "mcp-indexed": MCP_INDEXED_SOURCE_READING_INSTRUCTION,
  "mcp-direct": MCP_DIRECT_SOURCE_READING_INSTRUCTION,
};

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
export function branchTaskText(
  task: string,
  language: string,
  pageReading?: BranchPageReading,
): string {
  const reading = pageReading ? READING_INSTRUCTIONS[pageReading] : SOURCE_READING_INSTRUCTION;
  return `${task}\n\n${reading}\n\n${branchLanguageInstruction(language)}`;
}

export const BRANCH_TASK_WRAPPER_CHARS = branchTaskText(
  "",
  "x".repeat(MAX_LANGUAGE_TAG_CHARS),
).length;
