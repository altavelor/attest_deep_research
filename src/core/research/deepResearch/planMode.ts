export const RESEARCH_PLAN_MODES = ["strict", "propose", "auto"] as const;

export type ResearchPlanMode = (typeof RESEARCH_PLAN_MODES)[number];

/**
 * Reads the plan mode a chat stores for one research. Anything missing, malformed or belonging to
 * another research reads as propose.
 */
export function planModeOf(value: unknown, researchId: string): ResearchPlanMode {
  const stored = (typeof value === "object" && value !== null ? value : {}) as {
    researchId?: unknown;
    mode?: unknown;
  };
  if (stored.researchId !== researchId) return "propose";
  return RESEARCH_PLAN_MODES.find((mode) => mode === stored.mode) ?? "propose";
}
