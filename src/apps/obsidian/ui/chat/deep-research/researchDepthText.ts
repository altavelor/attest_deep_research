import type { Translate } from "@adapters/i18n";
import {
  PLAN_REVIEW_LIMITS,
  REPORT_REVIEW_LIMITS,
  RESEARCH_PRESET_LIMITS,
  type ResearchPreset,
} from "@core/research/deepResearch";

/** Describes a research depth using its live preset and review limits. */
export function researchDepthDescription(t: Translate, preset: ResearchPreset): string {
  const limits = RESEARCH_PRESET_LIMITS[preset];
  return t("chat.deepResearch.depth.descriptionNoHypotheses", {
    branches: limits.branches,
    searches: limits.searchesTotal,
    reviews: PLAN_REVIEW_LIMITS[preset].reviews,
    reportReviews: REPORT_REVIEW_LIMITS[preset].rounds,
  });
}

export function researchDepthMeta(t: Translate, preset: ResearchPreset): string {
  return t("chat.deepResearch.depth.meta", { value: t(`chat.deepResearch.depth.value.${preset}`) });
}
