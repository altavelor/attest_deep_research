import type { ResearchStatePort } from "@application/ports/researchState";
import {
  applyPlanProposal,
  deepResearchRejected,
  parsePlanReviewChoice,
  researchLanguageOf,
  type ResearchDecision,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ResearchExecutionContext } from "../strategies/ResearchStrategy";
import type { DeepResearchStrategyDeps } from "./DeepResearchStrategy";
import { runApprovedTurn, type TurnEvents } from "./deepResearchRun";

/**
 * Applies the user's choice on the pending plan review proposal, commits it and runs the research
 * from the new plan, so that runners, session ceiling and budget are built from it. An old approved
 * plan asks about its age before any branch starts.
 */
export async function* planReviewTurn(
  deps: DeepResearchStrategyDeps,
  ctx: ResearchExecutionContext,
  port: ResearchStatePort,
  active: ResearchState,
  decision: ResearchDecision,
  createId: (prefix: string) => string,
): TurnEvents {
  const choice = parsePlanReviewChoice(decision.payload);
  if (!choice) {
    throw deepResearchRejected("research-invalid-decision", "The decision is malformed.");
  }
  const applied = applyPlanProposal(
    active,
    choice,
    deps.now().toISOString(),
    deps.researchLabels.labelsFor(researchLanguageOf(active)),
  );
  if (!applied.ok) throw deepResearchRejected(applied.code, applied.message);
  await port.commit(applied.state, active.revision);
  return yield* runApprovedTurn(deps, ctx, port, applied.state, createId, {
    planReviewAnswered: true,
  });
}
