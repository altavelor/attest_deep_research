import type { Translate } from "@adapters/i18n";
import type { ResearchStep } from "@core/research/deepResearch";

/** Describes what a research does right now, in the language of the interface. */
export function researchStepText(step: ResearchStep, t: Translate): string {
  const section = step.headings.at(-1);
  if (step.words === 0 && step.thinking !== undefined) {
    return t("chat.deepResearch.progress.step.thinking", { words: step.thinking });
  }
  return section === undefined
    ? t("chat.deepResearch.progress.step.writing", { words: step.words })
    : t("chat.deepResearch.progress.step.writingSection", { section, words: step.words });
}
