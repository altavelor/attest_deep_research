import type { Translate } from "@adapters/i18n";
import {
  PLAN_REVIEW_LIMITS,
  RESEARCH_PRESET_LIMITS,
  type ResearchPreset,
} from "@core/research/deepResearch";

/** Describes a research depth using its live preset and review limits. */
export function researchDepthDescription(t: Translate, preset: ResearchPreset): string {
  const limits = RESEARCH_PRESET_LIMITS[preset];
  const cycles = limits.researchCycles - 1;
  return t(
    cycles === 0
      ? "chat.deepResearch.depth.descriptionNoHypotheses"
      : "chat.deepResearch.depth.description",
    {
      branches: limits.branches,
      searches: limits.searchesTotal,
      minutes: limits.activeExecutionMs / 60_000,
      cycles,
      reviews: PLAN_REVIEW_LIMITS[preset].reviews,
    },
  );
}

export function researchDepthMeta(t: Translate, preset: ResearchPreset): string {
  return t("chat.deepResearch.depth.meta", { value: t(`chat.deepResearch.depth.value.${preset}`) });
}
