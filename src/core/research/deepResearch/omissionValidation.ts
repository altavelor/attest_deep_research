import { isRevision } from "./planValidation";
import type { BranchFinding } from "./types";

/**
 * Reads the stored counts of what storage removed from a finding, each absent or a non-negative
 * safe integer, or returns undefined when one is anything else.
 */
export function readOmissions(
  value: Record<string, unknown>,
): Pick<BranchFinding, "omittedChars" | "omittedClaims"> | undefined {
  const { omittedChars, omittedClaims } = value;
  if (![omittedChars, omittedClaims].every((count) => count === undefined || isRevision(count))) {
    return undefined;
  }
  return {
    ...(omittedChars === undefined ? {} : { omittedChars: omittedChars as number }),
    ...(omittedClaims === undefined ? {} : { omittedClaims: omittedClaims as number }),
  };
}
