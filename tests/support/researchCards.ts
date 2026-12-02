import { vi } from "vitest";

import type { ResearchPlanMode } from "@core/research/deepResearch";

/** Builds the plan mode members of a research card context: a fixed stored mode and a recorded change. */
export function planModeControls(mode: ResearchPlanMode = "strict") {
  return { planMode: (): ResearchPlanMode => mode, onPlanMode: vi.fn() };
}
