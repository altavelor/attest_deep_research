import type { ResearchStatePort } from "@application/ports/researchState";
import {
  applyPlanProposal,
  autoPlanChoice,
  type ResearchLabels,
  type ResearchState,
} from "@core/research/deepResearch";

/**
 * Answers the plan review a paused research waits on by adding every step its proposal offers, and
 * returns the committed state to run from. It returns null when the proposal needs the user.
 */
export async function answerPlanReviewAutomatically(
  port: ResearchStatePort,
  paused: ResearchState,
  now: string,
  labels: ResearchLabels,
): Promise<ResearchState | null> {
  const choice = autoPlanChoice(paused);
  if (!choice) return null;
  const applied = applyPlanProposal(paused, choice, now, labels);
  if (!applied.ok) return null;
  await port.commit(applied.state, paused.revision);
  return applied.state;
}
