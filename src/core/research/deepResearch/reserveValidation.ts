import { isRevision } from "./planValidation";
import type { ResearchBudgetState } from "./types";

/** Reads the stored use of the budget reserve; null when none was recorded, undefined when malformed. */
export function readReserveUsed(
  value: unknown,
): NonNullable<ResearchBudgetState["reserveUsed"]> | null | undefined {
  if (value === undefined) return null;
  if (!isRecord(value) || !isRevision(value.searches) || !isRevision(value.modelRounds)) {
    return undefined;
  }
  return { searches: value.searches, modelRounds: value.modelRounds };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
