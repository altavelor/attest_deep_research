import type { AttestSettings } from "@adapters/settings";
import type { Translate } from "@adapters/i18n";

/** Builds the one-line summary shown on a closed retrieval group from the current settings. */
export function retrievalGroupSummary(
  t: Translate,
  settings: AttestSettings,
  group: "graph" | "searchCalc",
): string {
  const state = (on: boolean) => t(on ? "common.on" : "common.off");
  if (group === "graph") {
    return t("settings.retrieval.group.graph.summary", {
      linked: state(settings.useLinkedNotes),
      backlinks: state(settings.includeBacklinks),
      depth: settings.graphContextDepth,
    });
  }
  return t("settings.retrieval.group.searchCalc.summary", {
    expand: state(settings.expandSearchQuery),
    calc: state(settings.scriptCalculations),
  });
}
