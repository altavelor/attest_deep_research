import {
  CASCADE_FIRST_WAVE_DIRECT,
  CASCADE_FIRST_WAVE_REFINE,
  CASCADE_NEXT_WAVE,
  mergeRankedResults,
  pressureNarrowing,
  type WebPressure,
  type WebSearchStage,
} from "@core/web";
import type { SearchProviderResult, WebSearchOptions } from "@application/ports";
import { applyCallFilters } from "./callFilters";

export interface CascadeRule {
  sizes: { first: number; next: number; cap?: number };
  maxWaves?: number;
  isEnough(lists: readonly SearchProviderResult[][]): boolean;
}

/**
 * Builds the cascade of one search: the wave sizes of its stage narrowed by the scope's pressure, the
 * most waves it may walk, and the test that stops it once `target` distinct results survive the call's
 * own host and `not` filters.
 */
export function cascadeRule(
  stage: WebSearchStage,
  options: Pick<WebSearchOptions, "allowedHosts" | "structured">,
  target: number,
  pressure: WebPressure = "normal",
): CascadeRule {
  const { openingCap, maxWaves } = pressureNarrowing(pressure);
  const first = stage === "direct" ? CASCADE_FIRST_WAVE_DIRECT : CASCADE_FIRST_WAVE_REFINE;
  return {
    sizes: {
      first: Math.min(first, openingCap ?? first),
      next: CASCADE_NEXT_WAVE,
      ...(openingCap !== undefined ? { cap: openingCap } : {}),
    },
    ...(maxWaves !== undefined ? { maxWaves } : {}),
    isEnough: (lists) =>
      applyCallFilters(
        mergeRankedResults(lists, (result) => result.source.url),
        options,
      ).length >= target,
  };
}
