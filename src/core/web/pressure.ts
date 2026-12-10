import type { WebRequestTotals } from "@core/diagnosticsWeb";

export type WebPressure = "normal" | "elevated" | "high";

export const PRESSURE_ELEVATED_REQUESTS = 30;
export const PRESSURE_HIGH_REQUESTS = 60;

export interface PressureNarrowing {
  openingCap?: number;
  maxWaves?: number;
}

/** Names how heavily a scope has used the web: `high` once its budget is spent or it reached 60 requests, `elevated` from 30. */
export function webPressureOf(
  totals: Pick<WebRequestTotals, "requests">,
  budgetSpent: boolean,
): WebPressure {
  if (budgetSpent || totals.requests >= PRESSURE_HIGH_REQUESTS) return "high";
  return totals.requests >= PRESSURE_ELEVATED_REQUESTS ? "elevated" : "normal";
}

/**
 * Gives the most sources the first wave may hold and the most waves a search may walk. One source is
 * always kept, so a search under pressure still asks something.
 */
export function pressureNarrowing(pressure: WebPressure): PressureNarrowing {
  if (pressure === "high") return { openingCap: 1, maxWaves: 1 };
  if (pressure === "elevated") return { openingCap: 1, maxWaves: 2 };
  return {};
}
