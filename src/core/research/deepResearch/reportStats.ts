import { isRecord } from "@core/media/artifactGuards";
import { MAX_RESEARCH_BRANCHES, MAX_RESEARCH_TEXT_CHARS } from "./limits";
import { isResearchId, isRevision } from "./planValidation";
import type { ResearchBudgetState, ResearchReportStats } from "./types";

/**
 * Reads the optional stats of a report summary: undefined when absent, null when malformed. A
 * report written before the stats existed has none, and malformed shortened branches are dropped.
 */
export function readReportStats(value: unknown): ResearchReportStats | null | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "object" ||
    value === null ||
    !isRevision((value as ResearchReportStats).sourcesFound) ||
    !isRevision((value as ResearchReportStats).sourcesCited) ||
    (value as ResearchReportStats).sourcesCited > (value as ResearchReportStats).sourcesFound ||
    !isRevision((value as ResearchReportStats).documentsOpened) ||
    !isRevision((value as ResearchReportStats).removedCitations) ||
    !isBranchTitles((value as ResearchReportStats).uncitedBranches)
  ) {
    return null;
  }
  const stats = value as ResearchReportStats;
  return {
    sourcesFound: stats.sourcesFound,
    sourcesCited: stats.sourcesCited,
    documentsOpened: stats.documentsOpened,
    removedCitations: stats.removedCitations,
    uncitedBranches: copyBranchTitles(stats.uncitedBranches),
    ...(isBranchTitles(stats.shortenedBranches)
      ? { shortenedBranches: copyBranchTitles(stats.shortenedBranches) }
      : {}),
  };
}

function copyBranchTitles(
  branches: ResearchReportStats["uncitedBranches"],
): ResearchReportStats["uncitedBranches"] {
  return branches.map(({ branchId, title }) => ({ branchId, title }));
}

function isBranchTitles(value: unknown): value is ResearchReportStats["uncitedBranches"] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_RESEARCH_BRANCHES &&
    value.every(
      (entry: unknown) =>
        isRecord(entry) &&
        isResearchId(entry.branchId) &&
        typeof entry.title === "string" &&
        entry.title.length > 0 &&
        entry.title.length <= MAX_RESEARCH_TEXT_CHARS,
    )
  );
}

/** Counts each cited source once, regardless of how many revisions of it were cited. */
export function distinctCitedSources(citations: readonly string[]): number {
  return new Set(citations.map((id) => id.replace(/:revision-\d+$/u, ""))).size;
}

/**
 * Counts the sources a research found: the sources its child runs reported, or the documents it
 * read when the stored budget predates that count, and never fewer than the sources it cited.
 */
export function sourcesFound(budget: ResearchBudgetState, sourcesCited: number): number {
  return Math.max(budget.diagnostics.sources ?? budget.consumed.evidenceItems, sourcesCited);
}
