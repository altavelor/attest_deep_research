import type { ResearchStatePort } from "@application/ports/researchState";
import {
  applyReportReviewChoice,
  deepResearchRejected,
  parseReportReviewChoice,
  type ResearchDecision,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ResearchExecutionContext } from "../strategies/ResearchStrategy";
import type { DeepResearchStrategyDeps } from "./DeepResearchStrategy";
import { runApprovedTurn, type TurnEvents } from "./deepResearchRun";

/**
 * Applies the user's choice of the fixes a report review proposes, commits it and continues the
 * review from the new plan, so that the chosen branches run before the draft is revised. The plan's
 * age is not asked about, as the user has just seen the proposal.
 */
export async function* reportReviewTurn(
  deps: DeepResearchStrategyDeps,
  ctx: ResearchExecutionContext,
  port: ResearchStatePort,
  active: ResearchState,
  decision: ResearchDecision,
  createId: (prefix: string) => string,
): TurnEvents {
  const choice = parseReportReviewChoice(decision.payload);
  if (!choice) {
    throw deepResearchRejected("research-invalid-decision", "The decision is malformed.");
  }
  const applied = applyReportReviewChoice(active, choice, deps.now().toISOString());
  if (!applied.ok) throw deepResearchRejected(applied.code, applied.message);
  await port.commit(applied.state, active.revision);
  return yield* runApprovedTurn(deps, ctx, port, applied.state, createId);
}
