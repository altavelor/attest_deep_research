import type { ReviewCallDiagnostic } from "@core/diagnostics";

/** Reports a review call that was not made for lack of a finalization round and returns null. */
export function skippedReviewCall(
  deps: { observe?(call: ReviewCallDiagnostic): void },
  kind: ReviewCallDiagnostic["kind"],
  round: number,
): null {
  try {
    deps.observe?.({ kind, round, outcome: "no-round", inputChars: 0, outputChars: 0 });
  } catch {
    return null;
  }
  return null;
}
