import { describe, expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { chartCategories, horizontalDomain } from "@apps/obsidian/ui/chat/artifacts/chartGeometry";
import { SERIES_SHAPES } from "@apps/obsidian/ui/chat/artifacts/chartSvg";
import {
  attributionText,
  isPageReference,
} from "@apps/obsidian/ui/chat/artifacts/imageAttribution";
import type { AnswerImage, ChartArtifact } from "@core/media";

const t = createTranslator("en").t;

const barChart: ChartArtifact = {
  type: "chart",
  id: "c1",
  title: "Revenue",
  chartType: "bar",
  series: [
    {
      name: "2025",
      points: [
        { x: "Q1", y: 10 },
        { x: "Q2", y: 30 },
      ],
    },
    { name: "2026", points: [{ x: "Q2", y: 20 }] },
  ],
};

describe("chart geometry", () => {
  it("collects categories across series in first-seen order", () => {
    expect(chartCategories(barChart)).toEqual(["Q1", "Q2"]);
  });

  it("places numeric scatter points by magnitude, not by category order", () => {
    const domain = horizontalDomain({
      type: "chart",
      id: "c2",
      title: "Spread",
      chartType: "scatter",
      series: [
        {
          name: "s",
          points: [
            { x: 100, y: 3 },
            { x: 0, y: 1 },
            { x: 1, y: 2 },
          ],
        },
      ],
    });
    expect(domain.kind).toBe("number");
    expect(domain.categories.map((category) => domain.positionOf(category))).toEqual([0, 0.01, 1]);
  });

  it("keeps even bands for labels that are not all dates", () => {
    const domain = horizontalDomain({
      ...barChart,
      chartType: "line",
      series: [
        {
          name: "s",
          points: [
            { x: "2023", y: 1 },
            { x: "2024-02-30", y: 2 },
          ],
        },
      ],
    });
    expect(domain.kind).toBe("band");
    expect(domain.categories.map((category) => domain.positionOf(category))).toEqual([0.25, 0.75]);
  });

  it("gives each series a distinct marker shape so colour is not the only cue", () => {
    expect(new Set(SERIES_SHAPES).size).toBe(SERIES_SHAPES.length);
  });
});

describe("image attribution", () => {
  const base: AnswerImage = {
    id: "i1",
    fullUrl: "https://example.com/a.png",
    alt: "Alt",
    sourceUrl: "https://example.com/page",
    sourceLabel: "Example page",
  };

  it("never describes a plain page reference as licensed content", () => {
    expect(isPageReference(base)).toBe(true);
    expect(attributionText(base, t)).toBe("Referenced from Example page");
    expect(attributionText(base, t)).not.toMatch(/licen[cs]e/i);
  });

  it("shows provider licence metadata when the provider supplied it", () => {
    expect(
      attributionText(
        {
          ...base,
          sourceLabel: "Wikimedia Commons · Jane",
          licenceName: "CC BY-SA 4.0",
          licensed: true,
        },
        t,
      ),
    ).toBe("Wikimedia Commons · Jane · CC BY-SA 4.0");
  });

  it("attributes vault images to their document", () => {
    expect(
      attributionText(
        {
          ...base,
          fullUrl: undefined,
          vaultSource: { documentPath: "docs/a.pdf", locator: "page:1:0" },
          sourceLabel: "a.pdf",
        },
        t,
      ),
    ).toBe("From a.pdf");
  });
});
