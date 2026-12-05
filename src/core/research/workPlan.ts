import type { ResearchPreset } from "./deepResearch/types";

export type RoundStage = "work" | "wrap-up" | "answer";

export const WRAP_UP_ROUNDS_LEFT = 2;

const MIN_ROUNDS_FOR_WRAP_UP = 4;

const THINKING_ROUNDS: Readonly<Record<ResearchPreset, number>> = {
  conservative: 12,
  balanced: 30,
  thorough: 50,
};

/**
 * Places a model round within a run limited to `maxRounds` rounds whose last round is reserved for the answer.
 * The wrap-up round is the one with `WRAP_UP_ROUNDS_LEFT` tool rounds ahead of the answer, itself included.
 */
export function roundStage(round: number, maxRounds: number): RoundStage {
  if (maxRounds > 1 && round >= maxRounds) return "answer";
  if (maxRounds >= MIN_ROUNDS_FOR_WRAP_UP && round === maxRounds - WRAP_UP_ROUNDS_LEFT) {
    return "wrap-up";
  }
  return "work";
}

/** Builds the neutral notice that tells the model how many tool rounds remain before its final answer. */
export function wrapUpNotice(toolRoundsLeft: number): string {
  return (
    `Tool rounds remaining before the final answer, this one included: ${toolRoundsLeft}. ` +
    "Use them to finish the most important checks and prepare the answer; " +
    "in the answer, name the gaps that remain open."
  );
}

/** Returns the model rounds a Thinking turn may spend at the given work level, its answer round included. */
export function thinkingWorkLimits(level: ResearchPreset): { rounds: number } {
  return { rounds: THINKING_ROUNDS[level] };
}
