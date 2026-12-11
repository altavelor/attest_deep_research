import type { ResearchNote } from "./discoveryTypes";
import type { BranchExecution, ResearchDiscovery } from "./types";
import { boundNotes, currentHypotheses } from "./discovery";
import { omittedCharsField, withCitationTokens } from "./findingBounds";
import { highestEnough, shortenedFinding } from "./findingFit";
import { MAX_DISCOVERY_TEXT_CHARS } from "./limits";

export const MAX_RESEARCH_HYPOTHESES = 10;
export const MAX_RESEARCH_TESTS = 8;
export const MAX_RESEARCH_OBSERVATIONS = 8;
export const MAX_TEST_FINDING_CHARS = 6000;
export const MAX_TEST_FINDING_TOKENS = 24;
export const MAX_NOTE_TEXT_CHARS = 80;
export const MAX_OBSERVATION_QUOTE_CHARS = 300;
export const MAX_OBSERVATION_TOKENS = 2;
export const MAX_NOTE_TOKENS = 1;
export const MAX_DISCOVERY_OMISSIONS = 8;
export const MAX_DISCOVERY_BYTES = 150 * 1024;

export type DiscoveryRoomLimit = "hypotheses" | "tests" | "attempts";

/**
 * Returns how many hypotheses a cycle may still propose: the smallest of the room left under the
 * hypothesis bound, the test bound and the free attempts, never below zero. It names the limiting
 * term, preferring hypotheses, then tests, then attempts on a tie, and null when nothing limits it.
 */
export function discoveryRoom(input: { hypotheses: number; tests: number; freeAttempts: number }): {
  room: number;
  limitedBy: DiscoveryRoomLimit | null;
} {
  const terms: [DiscoveryRoomLimit, number][] = [
    ["hypotheses", MAX_RESEARCH_HYPOTHESES - input.hypotheses],
    ["tests", MAX_RESEARCH_TESTS - input.tests],
    ["attempts", input.freeAttempts],
  ];
  let limiting = terms[0]!;
  for (const term of terms) if (term[1] < limiting[1]) limiting = term;
  const room = Math.max(0, limiting[1]);
  const bound = Math.min(MAX_RESEARCH_HYPOTHESES, MAX_RESEARCH_TESTS);
  return { room, limitedBy: limiting[1] >= bound ? null : limiting[0] };
}

/** Returns the UTF-8 size of the discovery state as it is stored. */
export function discoveryBytes(discovery: ResearchDiscovery): number {
  return new TextEncoder().encode(JSON.stringify(discovery)).length;
}

/** Bounds a model or user text to a stored discovery field: whitespace collapsed, length cut. */
export function discoveryText(text: string, max: number = MAX_DISCOVERY_TEXT_CHARS): string {
  const bounded = text.replace(/\s+/gu, " ").trim().slice(0, max);
  const last = bounded.charCodeAt(bounded.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? bounded.slice(0, -1) : bounded;
}

/**
 * Bounds a discovery before it is written: at most 50 notes, dropping the oldest first except those
 * a current hypothesis references. It then drops the oldest notes, and after the last one shortens
 * the test findings, until the encoded discovery fits `MAX_DISCOVERY_BYTES`.
 */
export function boundDiscovery(discovery: ResearchDiscovery): ResearchDiscovery {
  const current = new Set(
    currentHypotheses(discovery.hypotheses).flatMap((hypothesis) => hypothesis.observationIds),
  );
  const referenced = new Set(
    discovery.observations
      .filter((observation) => current.has(observation.observationId))
      .flatMap((observation) => observation.citationTokens),
  );
  let notes: ResearchNote[] = boundNotes(discovery.notes, referenced);
  let bounded = { ...discovery, notes };
  while (notes.length > 0 && discoveryBytes(bounded) > MAX_DISCOVERY_BYTES) {
    notes = notes.slice(1);
    bounded = { ...discovery, notes };
  }
  return discoveryBytes(bounded) > MAX_DISCOVERY_BYTES ? withShorterFindings(bounded) : bounded;
}

/**
 * Cuts the test findings to the highest common length at which the discovery fits its byte cap, so
 * that the longest give way first, and records on each what it lost.
 */
function withShorterFindings(discovery: ResearchDiscovery): ResearchDiscovery {
  const cutTo = (limit: number): ResearchDiscovery => ({
    ...discovery,
    executions: discovery.executions.map((execution) =>
      execution.finding
        ? { ...execution, finding: shortenedFinding(execution.finding, limit) }
        : execution,
    ),
  });
  const fits = (limit: number): boolean => discoveryBytes(cutTo(limit)) <= MAX_DISCOVERY_BYTES;
  return cutTo(highestEnough(0, MAX_TEST_FINDING_CHARS, fits));
}

/**
 * Bounds the finding of a test work to the discovery bounds before it is stored: the text is cut
 * to `MAX_TEST_FINDING_CHARS` without splitting a surrogate pair and the removed characters are
 * recorded, and only the first `MAX_TEST_FINDING_TOKENS` tokens still cited in the cut text are kept.
 */
export function boundTestExecution(execution: BranchExecution): BranchExecution {
  const finding = execution.finding;
  if (!finding) return execution;
  let text = finding.text.slice(0, MAX_TEST_FINDING_CHARS);
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
  const citationTokens = finding.citationTokens
    .filter((token) => text.includes(`[${token}]`))
    .slice(0, MAX_TEST_FINDING_TOKENS);
  const omitted = omittedCharsField(finding.omittedChars, finding.text.length - text.length);
  return {
    ...execution,
    finding: { ...withCitationTokens(finding, citationTokens), text, ...omitted },
  };
}
