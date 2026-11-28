export const MAX_QUALITY_UNCITED_BRANCHES = 10;

export interface DeepResearchQuality {
  report: {
    sourcesFound: number;
    sourcesCited: number;
    documentsOpened: number;
    removedCitations: number;
    uncitedBranches: { branchId: string; title: string }[];
  } | null;
  verification: {
    supported: number;
    conflicted: number;
    unsupported: number;
    unresolved: number;
    uncoveredObjectives: number;
    coveredObjectives?: number;
  } | null;
}
