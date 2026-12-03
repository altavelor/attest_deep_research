import { vi } from "vitest";

import type { ResearchPlanMode } from "@core/research/deepResearch";

/** Builds the plan review members of a research card context: a fixed stored mode, a recorded change and no unchecked item. */
export function planReviewControls(mode: ResearchPlanMode = "strict") {
  return {
    planMode: (): ResearchPlanMode => mode,
    onPlanMode: vi.fn(),
    reviewExclusions: new Map<string, Set<string>>(),
  };
}
