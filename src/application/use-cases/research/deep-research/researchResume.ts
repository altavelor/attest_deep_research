import type { ResearchPhase, ResearchState } from "@core/research/deepResearch";

export interface ResearchResumeEntry {
  phase: ResearchPhase;
  synthesizing: boolean;
}

/**
 * Chooses the phase a resumed research turn commits first from the phase of its last barrier. A
 * research stored while testing hypotheses no longer tests them and goes on to write its report.
 */
export function researchResumeEntry(start: ResearchState): ResearchResumeEntry {
  const writing =
    start.phase === "synthesizing" ||
    start.phase === "verifying" ||
    start.phase === "discovering" ||
    start.phase === "awaiting-observation";
  return writing
    ? { phase: "synthesizing", synthesizing: true }
    : { phase: "gathering", synthesizing: false };
}
