import {
  cutPromptParts,
  EARLIER_RUN_HEADINGS,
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
import { SOURCE_READING_INSTRUCTION } from "./branchTask";
import { HYPOTHESIS_TEST_OPENING, UNREAD_SOURCES_OPENING } from "./discoveryDraft";
import { HANDOFF_BLOCK_OPENING, HANDOFF_RULES } from "./handoff";
import { LANGUAGE_INSTRUCTION_OPENING } from "./researchLanguage";

type Anchors = readonly (readonly [PromptPartKind, string])[];

const GATHER_ANCHORS: Anchors = [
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

const WRAPPER_OPENING = `${SOURCE_READING_INSTRUCTION}\n\n${LANGUAGE_INSTRUCTION_OPENING}`;
const BLOCK_TITLE_ENDING = ' ">';
const APPENDIX_OPENINGS = Object.values(EARLIER_RUN_HEADINGS).map((heading) => `\n\n${heading}`);

interface Wrapper {
  reading: number;
  language: number;
  appendix: number;
}

/**
 * Splits the task of a branch run, as stored, into the parts the host composed it from, with
 * everything later runs appended as one part. A run whose command is not a branch task, or a text
 * without its wrapper, yields no parts.
 */
export function splitBranchTask(content: string, command: string): PromptPart[] {
  const wrapper = taskWrapper(content, command);
  if (!wrapper) return [];
  const anchors = content.startsWith(HYPOTHESIS_TEST_OPENING) ? HYPOTHESIS_ANCHORS : GATHER_ANCHORS;
  return cutPromptParts(content, [
    { at: 0, kind: "task" },
    ...anchoredCuts(content.slice(0, wrapper.reading), anchors),
    { at: wrapper.reading, kind: "source-reading" },
    { at: wrapper.language, kind: "language" },
    { at: wrapper.appendix, kind: "earlier-runs" },
  ]);
}

/**
 * Locates the wrapper of a run's task in its stored text, which ends where the command ends when
 * the text is the command, alone or followed by appended context. A text that storage or redaction
 * changed is searched for the first wrapper that ends it or precedes an earlier-run heading.
 */
function taskWrapper(content: string, command: string): Wrapper | null {
  const own = closingWrapper(command);
  if (!own) return null;
  if (content !== command && !content.startsWith(`${command}\n\n`)) return firstWrapper(content);
  return { ...own, appendix: Math.min(content.length, command.length + 2) };
}

/** Returns the wrapper that ends the command of a branch run, or null for any other command. */
function closingWrapper(command: string): Wrapper | null {
  const reading = command.lastIndexOf(WRAPPER_OPENING);
  if (reading < 0) return null;
  const wrapper = wrapperAt(reading, command.length);
  return command.includes("\n", wrapper.language) ? null : wrapper;
}

/** Finds the first wrapper that ends the text or is followed by what an earlier run appends. */
function firstWrapper(content: string): Wrapper | null {
  for (
    let reading = content.indexOf(WRAPPER_OPENING);
    reading >= 0;
    reading = content.indexOf(WRAPPER_OPENING, reading + 1)
  ) {
    const wrapper = wrapperAt(reading, content.length);
    const lineEnd = content.indexOf("\n", wrapper.language);
    if (lineEnd < 0) return wrapper;
    if (APPENDIX_OPENINGS.some((opening) => content.startsWith(opening, lineEnd))) {
      return { ...wrapper, appendix: lineEnd + 2 };
    }
  }
  return null;
}

/** Describes a wrapper that starts at a position and is followed by an appendix at another. */
function wrapperAt(reading: number, appendix: number): Wrapper {
  return { reading, language: reading + SOURCE_READING_INSTRUCTION.length + 2, appendix };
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
  const line = task.slice(from).split("\n", 1)[0]!;
  const end = line.lastIndexOf(BLOCK_TITLE_ENDING);
  return line
    .slice(0, end < 0 ? line.length : end)
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}
