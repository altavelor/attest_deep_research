export const RESEARCH_PLAN_MODES = ["strict", "propose"] as const;

export type ResearchPlanMode = (typeof RESEARCH_PLAN_MODES)[number];
