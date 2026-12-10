import {
  CASCADE_FIRST_WAVE_DIRECT,
  CASCADE_FIRST_WAVE_REFINE,
  CASCADE_NEXT_WAVE,
  mergeRankedResults,
  type WebSearchStage,
} from "@core/web";
import type { SearchProviderResult, WebSearchOptions } from "@application/ports";
import { applyCallFilters } from "./callFilters";

export interface CascadeRule {
  sizes: { first: number; next: number };
  isEnough(lists: readonly SearchProviderResult[][]): boolean;
}

/**
 * Builds the cascade of one search: the wave sizes of its stage, and the test that stops it once
 * `target` distinct results survive the call's own host and `not` filters.
 */
export function cascadeRule(
  stage: WebSearchStage,
  options: Pick<WebSearchOptions, "allowedHosts" | "structured">,
  target: number,
): CascadeRule {
  return {
    sizes: {
      first: stage === "direct" ? CASCADE_FIRST_WAVE_DIRECT : CASCADE_FIRST_WAVE_REFINE,
      next: CASCADE_NEXT_WAVE,
    },
    isEnough: (lists) =>
      applyCallFilters(
        mergeRankedResults(lists, (result) => result.source.url),
        options,
      ).length >= target,
  };
}
