import type { PlanFinalStage } from "./researchPlanFlow";

export interface PlanViewState {
  revision: number;
  planOpen: boolean;
  selected: string | null;
  briefOpen: boolean;
  omissionsOpen: boolean;
  tab: "list" | "schema";
  marker: PlanFinalStage | number | null;
  sectionsOpen: boolean;
  schemaScrollLeft: number;
}

/** Keeps the card preferences and clears branch controls when the plan revision changes. */
export function planViewState(
  views: Map<string, PlanViewState> | undefined,
  researchId: string,
  revision: number,
): PlanViewState {
  const stored = views?.get(researchId);
  if (stored) {
    if (stored.revision !== revision) {
      stored.revision = revision;
      stored.selected = null;
      stored.marker = null;
      stored.sectionsOpen = false;
    }
    return stored;
  }
  const state: PlanViewState = {
    revision,
    planOpen: false,
    selected: null,
    briefOpen: false,
    omissionsOpen: false,
    tab: "list",
    marker: null,
    sectionsOpen: false,
    schemaScrollLeft: 0,
  };
  views?.set(researchId, state);
  return state;
}
