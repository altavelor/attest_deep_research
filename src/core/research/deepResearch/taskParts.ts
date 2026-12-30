import {
  cutPromptParts,
  type PromptCut,
  type PromptPart,
  type PromptPartKind,
} from "../subAgent/promptParts";
import {
  BRIEF_EXPECTED_OUTPUT_PREFIX,
  BRIEF_OBJECTIVES_HEADING,
  DEPENDENCY_GAP_OPENING,
} from "./branchBrief";
import { BRANCH_CLAIMS_INSTRUCTION } from "./branchClaims";
import { DATA_TABLE_INSTRUCTION } from "./dataTable";
import {
  INDEXED_SOURCE_READING_INSTRUCTION,
  MCP_DIRECT_SOURCE_READING_INSTRUCTION,
  MCP_INDEXED_SOURCE_READING_INSTRUCTION,
  SOURCE_READING_INSTRUCTION,
} from "./branchTask";
import { HYPOTHESIS_TEST_OPENING, UNREAD_SOURCES_OPENING } from "./discoveryDraft";
import { HANDOFF_BLOCK_OPENING, HANDOFF_RULES } from "./handoff";
import { LANGUAGE_INSTRUCTION_OPENING } from "./researchLanguage";

type Anchors = readonly (readonly [PromptPartKind, string])[];

const GATHER_ANCHORS: Anchors = [
  ["data-table-format", DATA_TABLE_INSTRUCTION],
  ["claims-format", BRANCH_CLAIMS_INSTRUCTION],
  ["handoff-rules", `${HANDOFF_RULES}\n\n${HANDOFF_BLOCK_OPENING}`],
  ["gaps", DEPENDENCY_GAP_OPENING],
  ["expected-output", BRIEF_EXPECTED_OUTPUT_PREFIX],
  ["objectives", BRIEF_OBJECTIVES_HEADING],
];

const HYPOTHESIS_ANCHORS: Anchors = [
  ["unread-sources", UNREAD_SOURCES_OPENING],
  ["hypothesis", "<hypothesis>"],
];

const READING_INSTRUCTIONS = [
  SOURCE_READING_INSTRUCTION,
  INDEXED_SOURCE_READING_INSTRUCTION,
  MCP_INDEXED_SOURCE_READING_INSTRUCTION,
  MCP_DIRECT_SOURCE_READING_INSTRUCTION,
];
const BLOCK_TITLE_ENDING = ' ">';

/**
 * Splits the task of a branch run, as stored, into the parts the host composed it from, with
 * everything later runs appended as one part. It yields no parts unless the command is a branch
 * task and the text is that command, alone or followed by a blank line and appended context.
 */
export function splitBranchTask(content: string, command: string): PromptPart[] {
  const wrapper = closingWrapper(command);
  if (!wrapper || (content !== command && !content.startsWith(`${command}\n\n`))) return [];
  const anchors = content.startsWith(HYPOTHESIS_TEST_OPENING) ? HYPOTHESIS_ANCHORS : GATHER_ANCHORS;
  return cutPromptParts(content, [
    { at: 0, kind: "task" },
    ...anchoredCuts(content.slice(0, wrapper.reading), anchors),
    { at: wrapper.reading, kind: "source-reading" },
    { at: wrapper.language, kind: "language" },
    { at: command.length + 2, kind: "earlier-runs" },
  ]);
}

/** Locates the wrapper that ends the command of a branch run, or returns null for any other. */
function closingWrapper(command: string): { reading: number; language: number } | null {
  for (const instruction of READING_INSTRUCTIONS) {
    const reading = command.lastIndexOf(`${instruction}\n\n${LANGUAGE_INSTRUCTION_OPENING}`);
    const language = reading + instruction.length + 2;
    if (reading >= 0 && !command.includes("\n", language)) return { reading, language };
  }
  return null;
}

/**
 * Finds the anchors from the end of a task in reverse composition order, each as its last
 * occurrence that starts a line before the anchor already found.
 */
function anchoredCuts(task: string, anchors: Anchors): PromptCut[] {
  let cuts: PromptCut[] = [];
  let end = task.length;
  for (const [kind, anchor] of anchors) {
    const before = task.slice(0, end);
    const at = `\n${before}`.lastIndexOf(`\n${anchor}`);
    if (at < 0) continue;
    const blocks = kind === "handoff-rules" ? blockCuts(before, at) : [];
    cuts = [{ at, kind }, ...blocks, ...cuts];
    end = at;
  }
  return cuts;
}

/** Starts a part at every handed-over block after the rules of a handoff. */
function blockCuts(task: string, from: number): PromptCut[] {
  const opening = `\n${HANDOFF_BLOCK_OPENING}`;
  const cuts: PromptCut[] = [];
  for (
    let found = task.indexOf(opening, from);
    found >= 0;
    found = task.indexOf(opening, found + 1)
  ) {
    cuts.push({ at: found + 1, kind: "handoff", title: blockTitle(task, found + opening.length) });
  }
  return cuts;
}

/** Reads the branch title from the rest of a block's opening line and removes its escaping. */
function blockTitle(task: string, from: number): string {
  const line = task.slice(from).split("\n", 1)[0];
  const end = line.lastIndexOf(BLOCK_TITLE_ENDING);
  return line
    .slice(0, end < 0 ? line.length : end)
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}
