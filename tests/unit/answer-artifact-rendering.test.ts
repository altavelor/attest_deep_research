// @vitest-environment happy-dom

import { App } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { renderBlockArtifact } from "@apps/obsidian/ui/chat/artifacts/blockRenderer";
import type { ArtifactRenderOptions } from "@apps/obsidian/ui/chat/artifacts/renderOptions";
import { chartCategories, horizontalDomain } from "@apps/obsidian/ui/chat/artifacts/chartGeometry";
import { SERIES_SHAPES } from "@apps/obsidian/ui/chat/artifacts/chartSvg";
import {
  attributionText,
  isPageReference,
} from "@apps/obsidian/ui/chat/artifacts/imageAttribution";
import type { ChatCitationRef } from "@apps/obsidian/ui/chat/citations/CitationPopover";
import type {
  AnswerImage,
  ChartArtifact,
  MetricItem,
  MetricsArtifact,
  TableArtifact,
  TimelineArtifact,
  TimelineItem,
} from "@core/media";
import { createContainer, resetDom } from "../support/domHarness";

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

function draw(
  block: Parameters<typeof renderBlockArtifact>[1],
  extra: Partial<ArtifactRenderOptions> = {},
): HTMLElement {
  const container = createContainer();
  renderBlockArtifact(container, block, {
    app: {} as App,
    t,
    locale: "en",
    answerDate: "2020-05-16T12:00:00",
    citation: () => undefined,
    openCitation: () => {},
    ...extra,
  });
  return container;
}

function texts(container: HTMLElement, selector: string): (string | null)[] {
  return Array.from(container.querySelectorAll(selector), (element) => element.textContent);
}

function barShares(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>(".attest-block__bar"), (bar) =>
    bar.style.getPropertyValue("--attest-block-share"),
  );
}

describe("block rendering", () => {
  afterEach(resetDom);

  function metrics(items: MetricItem[]): MetricsArtifact {
    return { type: "metrics", id: "m1", title: "Yields rose", items };
  }

  it("draws figure cards with deltas, and magnitude bars only for a wide spread of one unit", () => {
    const cards = draw(
      metrics([
        {
          label: "Rate",
          value: 14,
          decimals: 2,
          unit: "%",
          delta: { value: 0, text: "unchanged", tone: "neutral" },
        },
        {
          label: "Yield",
          value: 16.62,
          unit: "%",
          delta: { value: 0.44, unit: "pp", tone: "bad" },
          current: true,
        },
        {
          label: "Index",
          value: 1109.82,
          delta: { value: -1.28, unit: "%", text: "in May", tone: "good" },
          note: "at close",
        },
        {
          label: "Long",
          value: 17.28,
          unit: "years",
          delta: { value: 0, tone: "neutral" },
        },
      ]),
      { locale: "de" },
    );

    expect(texts(cards, ".attest-block__value")).toEqual([
      "14,00%",
      "16,62%",
      "1.109,82",
      "17,28\u00a0years",
    ]);
    expect(texts(cards, ".attest-block__delta")).toEqual([
      "unchanged",
      "▲ 0,44\u00a0pp",
      "▼ 1,28% in May",
      "0",
    ]);
    expect(
      Array.from(cards.querySelectorAll(".attest-block__delta"), (delta) => delta.classList[1]),
    ).toEqual(["is-neutral", "is-bad", "is-good", "is-neutral"]);
    expect(texts(cards, ".is-current .attest-block__label")).toEqual(["Yield"]);
    expect(texts(cards, ".attest-block__note")).toEqual(["at close"]);
    expect(barShares(cards)).toEqual([]);

    const spread = (...values: [number, string][]) =>
      barShares(draw(metrics(values.map(([value, unit]) => ({ label: unit, value, unit })))));
    expect(spread([30000, "t"], [3900, "t"], [500, "t"])).toEqual([
      "100%",
      "13%",
      `${(500 / 30000) * 100}%`,
    ]);
    expect(spread([201, "t"], [10, "t"])).toHaveLength(2);
    expect(spread([200, "t"], [10, "t"])).toEqual([]);
    expect(spread([30000, "t"], [500, "kg"])).toEqual([]);
    expect(spread([30000, "t"], [-500, "t"])).toEqual([]);
  });

  it("marks timeline events against the answer date and lays a close few out as a strip", () => {
    const timeline = (...items: (TimelineItem | string)[]): TimelineArtifact => ({
      type: "timeline",
      id: "t1",
      title: "Deadlines",
      items: items.map((item) => (typeof item === "string" ? { at: item, title: item } : item)),
    });
    const list = draw(
      timeline(
        "2019",
        "2020-04",
        { at: "2020-05-16", title: "Due", detail: "today of the answer" },
        "2020-05-30",
        "2021-02-30",
      ),
    );

    const states = (drawn: HTMLElement) =>
      Array.from(drawn.querySelectorAll(".attest-block__event"), (event) => event.classList[1]);
    expect(states(list)).toEqual(["is-past", "is-past", "is-next", "is-future", "is-future"]);
    expect(states(draw(timeline("2021-01-01", "2020", "2020-06-01", "2019-01-01")))).toEqual([
      "is-future",
      "is-future",
      "is-next",
      "is-past",
    ]);
    expect(texts(list, ".attest-block__date")).toEqual([
      "2019",
      "Apr 2020",
      "5/16/2020",
      "5/30/2020",
      "2021-02-30",
    ]);
    expect(texts(list, ".attest-block__badge")).toEqual(["next"]);
    expect(texts(list, ".attest-block__note")).toEqual(["today of the answer"]);
    expect(states(draw(timeline("2019", "2021"), { answerDate: "?" }))).toEqual([
      undefined,
      undefined,
    ]);

    const isStrip = (...dates: string[]) =>
      draw(timeline(...dates)).querySelector(".attest-block__timeline.is-strip") !== null;
    expect(isStrip("2020-10", "2020-12-18")).toBe(true);
    expect(isStrip("2020-10", "2020-11", "2020-12", "2020-12")).toBe(true);
    expect(isStrip("2020-09-30", "2020-10-01")).toBe(false);
    expect(isStrip("2020", "2020")).toBe(false);
    expect(isStrip("2020-10", "2020-10", "2020-11", "2020-11", "2020-12")).toBe(false);
  });

  const table = (rows: TableArtifact["rows"], barColumn?: number): TableArtifact => ({
    type: "table",
    id: "tb1",
    title: "Capacity",
    subtitle: "Tonnes a year",
    columns: [{ label: "Operator" }, { label: "Since" }, { label: "Tonnes", numeric: true }],
    rows,
    ...(barColumn === undefined ? {} : { barColumn }),
  });

  it("draws a table with numeric columns aligned and empty cells named", () => {
    const drawn = draw(
      table([
        ["<b>cylib</b>", 2026, 30000],
        ["Botree", " ", "unknown"],
      ]),
      { locale: "de" },
    );

    expect(texts(drawn, ".attest-artifact__title, .attest-artifact__subtitle")).toEqual([
      "Capacity",
      "Tonnes a year",
    ]);
    expect(texts(drawn, "th")).toEqual(["Operator", "Since", "Tonnes"]);
    expect(texts(drawn, "td")).toEqual([
      "<b>cylib</b>",
      "2026",
      "30.000",
      "Botree",
      "no data",
      "unknown",
    ]);
    expect(texts(drawn, ".is-numeric")).toEqual(["Tonnes", "30.000", "unknown"]);
    const years = [1899, 1900, 2100, 2101, 2026.5].map((value) => ["a", "b", value]);
    expect(texts(draw(table(years), { locale: "de" }), "td.is-numeric")).toEqual([
      "1.899",
      "1900",
      "2100",
      "2.101",
      "2.026,5",
    ]);
  });

  it("adds bars from zero only when the largest value is half again the smallest", () => {
    const shares = (...values: number[]) =>
      barShares(
        draw(
          table(
            values.map((value) => ["a", "b", value]),
            2,
          ),
        ),
      );

    expect(shares(15, 10, 0)).toEqual(["100%", `${(10 / 15) * 100}%`]);
    expect(shares(15, 10)).toHaveLength(2);
    expect(shares(14.9, 10)).toEqual([]);
    expect(shares(15, -10)).toEqual([]);
  });

  it("keeps the calculation of a block and a chart closed, with its lines and known sources", () => {
    const ref = { number: 3, key: "web:a" } as ChatCitationRef;
    const openCitation = vi.fn();
    const sourced = {
      citationIds: ["a", "a2", "unknown"],
      calculation: { lines: ["16.62 − 16.18 = 0.44", "0.44 × 100 = 44"] },
    };
    const options = {
      citation: (id: string) => (id.startsWith("a") ? ref : undefined),
      openCitation,
    };

    for (const block of [
      { ...metrics([{ label: "Now", value: 1 }]), ...sourced },
      { ...barChart, ...sourced },
    ]) {
      const drawn = draw(block, options);
      const details = drawn.querySelector<HTMLDetailsElement>(
        ".attest-artifact details.attest-block__calculation",
      )!;

      expect(details.open).toBe(false);
      expect(details.querySelector("summary")?.textContent).toBe("How it was calculated");
      expect(texts(drawn, ".attest-block__calculation-line")).toEqual(sourced.calculation.lines);
      expect(texts(details, ".attest-block__chip")).toEqual(["[3]"]);
      const chips = drawn.querySelectorAll<HTMLButtonElement>(".attest-block__chip");
      expect(chips).toHaveLength(2);
      chips[0]!.click();
    }

    expect(openCitation.mock.calls).toEqual([[ref], [ref]]);
  });
});
