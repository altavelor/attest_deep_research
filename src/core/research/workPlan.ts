import type { ResearchPreset } from "./deepResearch/types";

export type RoundStage = "work" | "wrap-up" | "answer";

export const WRAP_UP_ROUNDS_LEFT = 2;

const MIN_ROUNDS_FOR_WRAP_UP = 4;

const THINKING_LIMITS: Readonly<Record<ResearchPreset, { rounds: number; childRounds: number }>> = {
  conservative: { rounds: 12, childRounds: 12 },
  balanced: { rounds: 30, childRounds: 36 },
  thorough: { rounds: 50, childRounds: 60 },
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
    "where something stays open, say in the answer what is not known about the subject."
  );
}

/**
 * Returns the model rounds a Thinking turn may spend at the given work level, its answer round
 * included, and the rounds its sub-agents share.
 */
export function thinkingWorkLimits(level: ResearchPreset): { rounds: number; childRounds: number } {
  return { ...THINKING_LIMITS[level] };
}

/**
 * Counts the rounds left of a fixed total. A claim takes rounds only when that many remain; a
 * release returns non-negative rounds and never raises the remainder above the total.
 */
export class RoundPool {
  private left: number;

  constructor(private readonly total: number) {
    this.left = total;
  }

  get remaining(): number {
    return this.left;
  }

  claim(rounds: number): boolean {
    if (rounds > this.left) return false;
    this.left -= rounds;
    return true;
  }

  release(rounds: number): void {
    this.left = Math.min(this.total, this.left + Math.max(0, rounds));
  }
}
