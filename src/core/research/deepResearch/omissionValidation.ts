import { isRevision } from "./planValidation";
import type { BranchFinding } from "./types";

/**
 * Reads the stored count of the characters storage removed from a finding, absent or a non-negative
 * safe integer, or returns undefined when it is anything else.
 */
export function readOmissions(
  value: Record<string, unknown>,
): Pick<BranchFinding, "omittedChars"> | undefined {
  const { omittedChars } = value;
  if (omittedChars === undefined) return {};
  return isRevision(omittedChars) ? { omittedChars } : undefined;
}
