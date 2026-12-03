export interface PlanViewState {
  selected: string | null;
  openTasks: Set<string>;
  omissionsOpen: boolean;
}

/** Gets the view state for one research, creating it on first display. */
export function planViewState(
  views: Map<string, PlanViewState> | undefined,
  researchId: string,
): PlanViewState {
  const stored = views?.get(researchId);
  if (stored) return stored;
  const state: PlanViewState = { selected: null, openTasks: new Set(), omissionsOpen: false };
  views?.set(researchId, state);
  return state;
}
