export interface PlanViewState {
  revision: number;
  selected: string | null;
  openTasks: Set<string>;
  omissionsOpen: boolean;
  mapOpen: boolean | null;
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
      stored.openTasks.clear();
    }
    return stored;
  }
  const state: PlanViewState = {
    revision,
    selected: null,
    openTasks: new Set(),
    omissionsOpen: false,
    mapOpen: null,
  };
  views?.set(researchId, state);
  return state;
}
