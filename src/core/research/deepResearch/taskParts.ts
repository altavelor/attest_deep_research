import type { SubAgentInitialPrompt } from "../subAgent/observationModel";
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

export type BranchTaskPlace = "first-run" | "later-run-of-branch-session" | "unknown";

interface Wrapper {
  reading: number;
  language: number;
  appendix: number;
}

/**
 * Splits the task of a branch run, as stored, into the parts the host composed it from, with
 * everything later runs appended as one part. A text without the branch task wrapper, looked for
 * according to the run's place in its session, yields no parts.
 */
export function splitBranchTask(content: string, place: BranchTaskPlace = "unknown"): PromptPart[] {
  const wrapper = findWrapper(content, place);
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
 * Tells where a run stands in its session, from its position among all runs and the captured
 * prompt of the first one: only a first run that is a branch task shows that later tasks are too.
 */
export function branchTaskPlace(
  runIndex: number,
  firstPrompt: SubAgentInitialPrompt | undefined,
): BranchTaskPlace {
  if (runIndex === 0) return "first-run";
  const branchSession = firstPrompt?.messages.some(
    ({ role, content }) => role === "user" && findWrapper(content, "first-run") !== null,
  );
  return branchSession ? "later-run-of-branch-session" : "unknown";
}

/**
 * Finds the first wrapper that ends the text or is followed by what an earlier run appends, which
 * a first run never is. For a run in an unknown place a wrapper counts only when it starts before
 * anything that looks appended, so appended text cannot forge one.
 */
function findWrapper(content: string, place: BranchTaskPlace): Wrapper | null {
  const limit = place === "unknown" ? appendixStart(content) : content.length;
  for (
    let reading = content.indexOf(WRAPPER_OPENING);
    reading >= 0 && reading < limit;
    reading = content.indexOf(WRAPPER_OPENING, reading + 1)
  ) {
    const language = reading + SOURCE_READING_INSTRUCTION.length + 2;
    const lineEnd = content.indexOf("\n", language);
    if (lineEnd < 0) return { reading, language, appendix: content.length };
    if (place !== "first-run" && APPENDIX_OPENINGS.some((at) => content.startsWith(at, lineEnd))) {
      return { reading, language, appendix: lineEnd + 2 };
    }
  }
  return null;
}

/** Returns where the first blank line before an earlier-run heading starts, or the text's length. */
function appendixStart(content: string): number {
  const found = APPENDIX_OPENINGS.map((opening) => content.indexOf(opening)).filter(
    (at) => at >= 0,
  );
  return Math.min(content.length, ...found);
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
