import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "@adapters/settings";
import { createTranslator } from "@adapters/i18n";
import { retrievalGroupSummary } from "@apps/obsidian/ui/settings/retrievalSummary";

describe("retrievalGroupSummary", () => {
  it("reflects the toggles and the depth of each closed group", () => {
    const { t } = createTranslator("en");
    const settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      useLinkedNotes: true,
      includeBacklinks: false,
      graphContextDepth: 2 as const,
      expandSearchQuery: false,
      scriptCalculations: true,
    };
    expect(retrievalGroupSummary(t, settings, "graph")).toBe(
      "Linked notes on · backlinks off · depth 2",
    );
    expect(retrievalGroupSummary(t, settings, "searchCalc")).toBe(
      "Query expansion off · calculations on",
    );
  });
});
