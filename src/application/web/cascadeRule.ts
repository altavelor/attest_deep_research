import {
  CASCADE_FIRST_WAVE_DIRECT,
  CASCADE_FIRST_WAVE_REFINE,
  CASCADE_NEXT_WAVE,
  excludeNegatedResults,
  hostAllowed,
  mergeRankedResults,
  type WebSearchStage,
} from "@core/web";
import type { SearchProviderResult, WebSearchOptions } from "@application/ports";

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
    isEnough: (lists) => countUsableResults(lists, options) >= target,
  };
}

function countUsableResults(
  lists: readonly SearchProviderResult[][],
  { allowedHosts = [], structured }: Pick<WebSearchOptions, "allowedHosts" | "structured">,
): number {
  const onAllowedHosts = mergeRankedResults(lists, (result) => result.source.url).filter((result) =>
    hostAllowed(result.source.url, allowedHosts),
  );
  return excludeNegatedResults(
    onAllowedHosts.map(({ source }) => ({
      title: source.title ?? "",
      snippet: source.snippet ?? "",
    })),
    structured?.not ?? [],
  ).length;
}
