import { RESEARCH_PRESET_LIMITS } from "./limits";
import type { ResearchBudgetState, ResearchLimits, ResearchPlan, ResearchPreset } from "./types";

const SCALED_LIMITS = [
  "childSessions",
  "attemptsTotal",
  "modelRoundsTotal",
  "searchesTotal",
  "evidenceItemsTotal",
  "activeExecutionMs",
] as const satisfies readonly (keyof ResearchLimits)[];

/**
 * Returns a plan's preset limits, with shared totals grown by one preset branch's share for each
 * enabled branch of the user's plan above the preset's count, and never fewer child sessions than
 * enabled branches. A plan that tests hypotheses gives every branch one more attempt and the total
 * one per planned verification follow-up, as stored budgets rely on that. A branch added by a plan
 * review grows only the total attempts, by its own attempt cap, because the budget reserve pays it.
 */
export function budgetLimits(plan: Pick<ResearchPlan, "limits" | "branches">): ResearchLimits {
  const { limits } = plan;
  const enabled = plan.branches.filter((branch) => branch.enabled);
  const added = enabled.filter((branch) => branch.origin === "review").length;
  const extra = limits.branches > 0 ? Math.max(0, enabled.length - added - limits.branches) : 0;
  const grown = { ...limits };
  for (const key of SCALED_LIMITS) {
    grown[key] = limits[key] + Math.ceil((limits[key] * extra) / Math.max(1, limits.branches));
  }
  grown.childSessions = Math.max(grown.childSessions, enabled.length);
  if (limits.researchCycles > 1) {
    grown.attemptsPerBranch += 1;
    grown.attemptsTotal += limits.verificationFollowUps;
  }
  grown.attemptsTotal += added * grown.attemptsPerBranch;
  return grown;
}

/**
 * Checks whether a stored closure is one the current rules no longer produce: a time limit or an
 * exhausted evidence total.
 */
export function isRetiredClosure(closed: ResearchBudgetState["closed"]): boolean {
  return (
    closed?.reason === "time" ||
    (closed?.reason === "exhausted" && closed.dimension === "evidenceItems")
  );
}

/** Checks whether a fresh plan of the requested preset can carry the research's spent budget. */
export function presetFitsBudget(
  budget: ResearchBudgetState | null,
  preset: ResearchPreset,
): boolean {
  if (!budget) return true;
  const limits = budgetLimits({ limits: RESEARCH_PRESET_LIMITS[preset], branches: [] });
  return (!budget.closed || isRetiredClosure(budget.closed)) && budgetFitsLimits(budget, limits);
}

/** Checks the spent and allocated amounts that a plan's limits bound in storage. */
export function budgetFitsLimits(budget: ResearchBudgetState, limits: ResearchLimits): boolean {
  const { consumed, openAllocations, attemptsByBranch } = budget;
  const open = (key: "modelRounds" | "searches"): number =>
    openAllocations.reduce((total, allocation) => total + allocation[key], 0);
  return (
    consumed.branchAttempts <= limits.attemptsTotal &&
    Object.values(attemptsByBranch).every((count) => count <= limits.attemptsPerBranch) &&
    consumed.modelRounds + open("modelRounds") <= limits.modelRoundsTotal &&
    consumed.searches + open("searches") <= limits.searchesTotal
  );
}
