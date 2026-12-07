import { MAX_QUALITY_UNCITED_BRANCHES, type DeepResearchQuality } from "@core/diagnosticsQuality";
import { boundDiagnosticText } from "@core/research/deepResearch";
import { Rec, countOf, recordOf, recordsOf, textOf } from "./rowReaders";

const REPORT_COUNTS = [
  "sourcesFound",
  "sourcesCited",
  "documentsOpened",
  "removedCitations",
] as const;
const VERIFICATION_COUNTS = [
  "supported",
  "conflicted",
  "unsupported",
  "unresolved",
  "uncoveredObjectives",
] as const;

/** Returns the saved quality block with each group null unless it is an object of valid counts, or undefined when the block itself is not an object. */
export function qualityOf(value: unknown): DeepResearchQuality | undefined {
  const quality = recordOf(value);
  if (!quality) return undefined;
  return {
    report: reportOf(recordOf(quality.report)),
    verification: verificationOf(recordOf(quality.verification)),
  };
}

function reportOf(report: Rec | undefined): DeepResearchQuality["report"] {
  const counts = report && countsOf(report, REPORT_COUNTS);
  if (!report || !counts) return null;
  return {
    ...counts,
    uncitedBranches: recordsOf(report.uncitedBranches)
      .slice(0, MAX_QUALITY_UNCITED_BRANCHES)
      .map((branch) => ({
        branchId: boundDiagnosticText(textOf(branch.branchId) ?? ""),
        title: boundDiagnosticText(textOf(branch.title) ?? ""),
      })),
  } as NonNullable<DeepResearchQuality["report"]>;
}

function verificationOf(verification: Rec | undefined): DeepResearchQuality["verification"] {
  const counts = verification && countsOf(verification, VERIFICATION_COUNTS);
  if (!verification || !counts) return null;
  const covered = countOf(verification.coveredObjectives);
  return {
    ...counts,
    ...(covered === undefined ? {} : { coveredObjectives: covered }),
  } as NonNullable<DeepResearchQuality["verification"]>;
}

function countsOf<K extends string>(
  source: Rec,
  keys: readonly K[],
): Record<K, number> | undefined {
  const counts = keys.map((key) => [key, countOf(source[key])] as const);
  if (counts.some(([, count]) => count === undefined)) return undefined;
  return Object.fromEntries(counts) as Record<K, number>;
}
