// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import type { ChartArtifact } from "@core/media";
import {
  disposeChartArtifacts,
  renderChartArtifact,
} from "@apps/obsidian/ui/chat/artifacts/chartRenderer";
import {
  formatChartNumber,
  formatChartTicks,
  niceTicks,
  textWidth,
} from "@apps/obsidian/ui/chat/artifacts/chartGeometry";
import {
  installObsidianDomHelpers,
  installResizeObserverMock,
  resetDom,
} from "../support/domHarness";

const t = createTranslator("en").t;
const nonZeroNote = t("chat.artifact.chart.nonZeroAxis");

function chart(overrides: Partial<ChartArtifact>): ChartArtifact {
  return {
    type: "chart",
    id: "chart",
    title: "Monthly results",
    chartType: "line",
    xLabel: "Month",
    yLabel: "Count",
    caption: "Collected during the experiment.",
    series: [
      {
        name: "First",
        points: [
          { x: "January", y: 2 },
          { x: "A very long category", y: -1 },
        ],
      },
      {
        name: "Second",
        points: [
          { x: "January", y: 1 },
          { x: "A very long category", y: 4 },
        ],
      },
    ],
    ...overrides,
  };
}

function series(name: string, values: Record<string, number>): ChartArtifact["series"][number] {
  return { name, points: Object.entries(values).map(([x, y]) => ({ x, y })) };
}

function render(overrides: Partial<ChartArtifact>): HTMLElement {
  const container = document.createElement("div");
  renderChartArtifact(container, chart(overrides), { t, locale: "en" });
  return container;
}

function all(container: HTMLElement, selector: string): Element[] {
  return Array.from(container.querySelectorAll(selector));
}

function texts(container: HTMLElement, selector: string): string[] {
  return all(container, selector).map((node) => node.textContent ?? "");
}

function number(element: Element, name: string): number {
  return Number(element.getAttribute(name));
}

function renderAt(width: number, overrides: Partial<ChartArtifact>): HTMLElement {
  const observer = installResizeObserverMock();
  const container = render(overrides);
  observer.resize(container.querySelector(".attest-chart__probe")!, width);
  return container;
}

function span(label: Element): { start: number; end: number } {
  const size = label.classList.contains("attest-chart__tick") ? 11 : 13;
  const width = textWidth(label.textContent!, size);
  const anchor = label.getAttribute("text-anchor");
  const offset = anchor === "end" ? width : anchor === "middle" ? width / 2 : 0;
  const start = number(label, "x") - offset;
  return { start, end: start + width };
}

function expectInside(container: HTMLElement, width: number): void {
  for (const label of all(container, ".attest-chart__value, .attest-chart__tick")) {
    expect(span(label).start, label.textContent!).toBeGreaterThanOrEqual(0);
    expect(span(label).end, label.textContent!).toBeLessThanOrEqual(width);
  }
  for (const bar of all(container, "rect.attest-chart__bar")) {
    expect(number(bar, "x")).toBeGreaterThanOrEqual(0);
    expect(number(bar, "x") + number(bar, "width")).toBeLessThanOrEqual(width);
  }
  expect(container.querySelector("svg")!.outerHTML).not.toMatch(/NaN|Infinity/);
}

describe("renderChartArtifact", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(() => {
    vi.unstubAllGlobals();
    resetDom();
  });

  it("renders a labelled line chart with a zero line, polylines, markers, legend and table", () => {
    const container = render({ subtitle: "Per month" });

    expect(container.querySelector("svg")?.getAttribute("aria-label")).toContain("Monthly results");
    expect(container.querySelector(".attest-artifact__subtitle")?.textContent).toBe("Per month");
    expect(
      all(container, "polyline").map((line) => line.getAttribute("points")!.split(" ").length),
    ).toEqual([2, 2]);
    expect(all(container, ".attest-chart__series .attest-chart__marker")).toHaveLength(4);
    expect(all(container, ".attest-chart__axis-label")).toHaveLength(2);
    expect(all(container, ".attest-chart__zero")).toHaveLength(1);
    expect(texts(container, ".attest-chart__legend-item")).toEqual(["First: -1", "Second: 4"]);
    expect(all(container, ".attest-chart__table tbody tr")).toHaveLength(2);
    expect(texts(container, ".attest-artifact__caption")).toEqual([
      "Collected during the experiment.",
    ]);

    const report = render({
      id: "report-chart-1",
      series: [series("First", { January: 0.00001 })],
    });
    expect(report.querySelector(".attest-chart__table tbody td:last-child")?.textContent).toBe(
      "0.00001",
    );
  });

  it("draws grouped horizontal bars with full labels and every value as text", () => {
    const container = render({ chartType: "bar" });

    expect(all(container, "rect.attest-chart__bar")).toHaveLength(4);
    expect(all(container, "polyline")).toHaveLength(0);
    expect(texts(container, ".attest-chart__value")).toEqual(["2", "1", "-1", "4"]);
    const widths = all(container, "rect.attest-chart__bar").map((bar) => number(bar, "width"));
    [2, 1, 1, 4].forEach((size, index) => expect(widths[index] / widths[1]).toBeCloseTo(size, 5));
    expect(texts(container, ".attest-chart__label")).toEqual(["January", "A very long category"]);
    expect(texts(container, ".attest-chart__legend-item")).toEqual(["First", "Second"]);

    const long = "Pine, mature and overmature stands of the northern district of the whole region";
    const wrapped = render({ chartType: "bar", series: [series("s", { [long]: 1 })] });
    const label = wrapped.querySelector(".attest-chart__label")!;
    const lines = Array.from(label.querySelectorAll("tspan"), (line) => line.textContent ?? "");
    expect(lines).toHaveLength(2);
    expect(lines[1].endsWith("…")).toBe(true);
    expect(label.querySelector("title")?.textContent).toBe(long);
  });

  it("extends negative bars left of zero and paints only the highlighted category", () => {
    const container = render({
      chartType: "bar",
      highlight: "Down",
      series: [series("s", { Up: 5, Down: -3 })],
    });

    const zero = number(container.querySelector(".attest-chart__zero")!, "x1");
    const [up, down] = all(container, "rect.attest-chart__bar");
    expect(number(up, "x")).toBeCloseTo(zero, 5);
    expect(number(down, "x") + number(down, "width")).toBeCloseTo(zero, 5);
    expect(number(down, "x")).toBeLessThan(zero);
    expect(up.classList.contains("is-muted")).toBe(true);
    expect(down.classList.contains("is-highlighted")).toBe(true);

    const long = "A category with a name long enough to fill the whole label column";
    const huge = 999999999999999;
    for (const width of [240, 440]) {
      const wide = renderAt(width, {
        chartType: "bar",
        series: [series("s", { [long]: huge, Down: -huge })],
      });
      expect(texts(wide, ".attest-chart__value")).toHaveLength(2);
      expectInside(wide, width);
      expect(all(wide, ".attest-chart__zero")).toHaveLength(width === 240 ? 2 : 1);
      expect(number(wide.querySelector("rect.attest-chart__bar")!, "x")).toBeCloseTo(
        number(wide.querySelector(".attest-chart__zero")!, "x1"),
        5,
      );
    }
  });

  it("draws a dumbbell only when both series cover the same categories", () => {
    const before = series("2027", { Lithium: 50, Cobalt: 90 });
    const dumbbell = render({
      chartType: "bar",
      variant: "dumbbell",
      series: [before, series("2031", { Lithium: 80, Cobalt: 95 })],
    });

    expect(all(dumbbell, ".attest-chart__connector")).toHaveLength(2);
    expect(texts(dumbbell, ".attest-chart__value")).toEqual(["50 → 80", "90 → 95"]);
    const hollow = dumbbell.querySelector(".attest-chart__series .is-hollow")!;
    const filled = hollow.nextElementSibling!;
    expect(number(hollow, "cx")).toBeLessThan(number(filled, "cx"));
    expect(texts(dumbbell, ".attest-artifact__caption")).toContain(nonZeroNote);

    const unmatched = render({
      chartType: "bar",
      variant: "dumbbell",
      series: [before, series("2031", { Lithium: 80 })],
    });
    expect(all(unmatched, ".attest-chart__connector")).toHaveLength(0);
    expect(all(unmatched, "rect.attest-chart__bar")).toHaveLength(3);

    const large = renderAt(320, {
      chartType: "bar",
      variant: "dumbbell",
      series: [
        series("a", { "A category with a long name": 999999999999999, B: 1234567890 }),
        series("b", { "A category with a long name": -999999999999999, B: 9876543210 }),
      ],
    });
    expect(texts(large, ".attest-chart__value")).toEqual([
      "999,999,999,999,999 →",
      "-999,999,999,999,999",
      "1,234,567,890 → 9,876,543,210",
    ]);
    expectInside(large, 320);
    const lastLabel = all(large, ".attest-chart__label")[1];
    const lastValue = all(large, ".attest-chart__value")[2];
    expect(number(lastValue, "y") - number(lastLabel, "y")).toBeGreaterThanOrEqual(16);

    const millions = renderAt(240, {
      chartType: "bar",
      variant: "dumbbell",
      series: [series("a", { A: -2000000 }), series("b", { A: 3000000 })],
    });
    expect(texts(millions, ".attest-chart__tick")).toContain("-2,000,000");

    const wrapped = renderAt(360, {
      chartType: "bar",
      variant: "dumbbell",
      series: [
        series("a", { "Operating cash flow": 12500000 }),
        series("b", { "Operating cash flow": 15000000 }),
      ],
    });
    const track = number(wrapped.querySelector(".attest-chart__connector")!, "y1");
    const value = number(wrapped.querySelector(".attest-chart__value")!, "y");
    expect(value - track).toBeLessThanOrEqual(20);
  });

  it.each([
    [5, 5, 0],
    [6, 0, 6],
  ])("draws a pie of %i slices as %i segments and %i ranked bars", (slices, segments, bars) => {
    const values = Object.fromEntries(
      Array.from({ length: slices }, (_, index) => [`Part ${index + 1}`, index + 1]),
    );
    const container = render({ chartType: "pie", series: [series("s", values)] });

    expect(all(container, "rect.attest-chart__segment")).toHaveLength(segments);
    expect(all(container, "rect.attest-chart__bar")).toHaveLength(bars);
    expect(all(container, "path")).toHaveLength(0);
    const rects = all(container, "rect.attest-chart__segment");
    rects.forEach((rect, index) => {
      expect(number(rect, "width") / number(rects[0], "width")).toBeCloseTo(index + 1, 5);
      if (index > 0) expect(number(rect, "x")).toBeGreaterThan(number(rects[index - 1], "x"));
    });
    if (segments > 0) {
      expect(texts(container, ".attest-chart__legend-item")[0]).toBe("Part 1: 1 (6.7%)");
    } else {
      expect(texts(container, ".attest-chart__value")).toEqual(["6", "5", "4", "3", "2", "1"]);
    }
  });

  it("spaces years by time, labels the outer points and states an axis away from zero", () => {
    const container = render({
      series: [series("Rate", { "2023": 5.99, "2027": 11.1, "2030": 8 })],
      caption: undefined,
    });

    const [first, second, third] = all(container, ".attest-chart__series .attest-chart__marker");
    expect(
      (number(second, "cx") - number(first, "cx")) / (number(third, "cx") - number(second, "cx")),
    ).toBeCloseTo(4 / 3, 5);
    expect(number(second, "cy")).toBeLessThan(number(third, "cy"));
    expect(number(third, "cy")).toBeLessThan(number(first, "cy"));
    expect(texts(container, ".attest-chart__value").sort()).toEqual(["11.1", "5.99", "8"]);
    const plotLeft = number(container.querySelector(".attest-chart__grid")!, "x1");
    for (const label of all(container, ".attest-chart__value")) {
      expect(number(label, "x")).toBeGreaterThanOrEqual(plotLeft);
    }
    expect(texts(container, ".attest-chart__axes .attest-chart__tick")).toEqual([
      "4",
      "6",
      "8",
      "10",
      "12",
    ]);
    expect(texts(container, ".attest-artifact__caption")).toEqual([nonZeroNote]);
    expect(container.querySelector("svg")?.getAttribute("aria-label")).toContain(nonZeroNote);

    const years = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [1976 + index, 1]));
    const crowded = all(render({ series: [series("s", years)] }), "svg > .attest-chart__tick");
    expect(crowded.length).toBeLessThan(50);
    expect([crowded[0].textContent, crowded.at(-1)!.textContent]).toEqual(["1976", "2025"]);
    crowded.slice(1).forEach((label, index) => {
      expect(span(label).start).toBeGreaterThan(span(crowded[index]).end);
    });
  });

  it("keeps geometry finite and tick labels distinct and inside for extreme values", () => {
    for (const chartType of ["bar", "line", "pie"] as const) {
      const values = chartType === "pie" ? { A: 1e308, B: 1e308 } : { A: -1e308, B: 1e308 };
      expectInside(renderAt(240, { chartType, series: [series("s", values)] }), 240);
    }
    const halves = all(
      render({ chartType: "pie", series: [series("s", { A: 1e308, B: 1e308 })] }),
      "rect.attest-chart__segment",
    ).map((rect) => number(rect, "width"));
    expect(halves).toEqual([319, 319]);

    const long = series("s", { A: -999999999999999, B: 999999999999999 });
    expectInside(renderAt(240, { series: [long] }), 240);
    const close = render({ series: [series("s", { A: 1.00001, B: 1.00002 })] });
    expect(texts(close, ".attest-chart__axes .attest-chart__tick")).toEqual([
      "1.00001",
      "1.000015",
      "1.00002",
    ]);
  });

  it("redraws at the measured width within bounds and stops observing once disposed", () => {
    const observer = installResizeObserverMock();
    const container = render({ chartType: "bar" });
    const probe = container.querySelector(".attest-chart__probe")!;
    const widthOf = (): string =>
      container.querySelector("svg")!.getAttribute("viewBox")!.split(" ")[2];

    for (const [measured, drawn] of [
      [320, "320"],
      [0, "320"],
      [2000, "680"],
      [100, "240"],
    ] as const) {
      observer.resize(probe, measured);
      expect(widthOf()).toBe(drawn);
    }
    expect(all(container, "rect.attest-chart__bar")).toHaveLength(4);

    disposeChartArtifacts(container);
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("chart numbers", () => {
  it("steps the axis by 1, 2 or 5 without pulling it to zero", () => {
    expect(niceTicks(0, 31500, 4)).toEqual([0, 10000, 20000, 30000, 40000]);
    expect(niceTicks(5.99, 11.1, 4)).toEqual([4, 6, 8, 10, 12]);
    expect(niceTicks(0.1, 0.45, 4)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
    expect(niceTicks(5, 5, 4)).toEqual([4.5, 5, 5.5]);
    expect(niceTicks(-1e308, 1e308, 4)).toEqual([-1e308, 1e308]);
    expect(niceTicks(0, 1.7e308, 4)).toEqual([0, 1.7e308]);
    expect(niceTicks(1.7e308, 1.7e308, 4).every(Number.isFinite)).toBe(true);
  });

  it("writes numbers in the locale without losing small values", () => {
    expect(formatChartNumber(31500, "en")).toBe("31,500");
    expect(formatChartNumber(5.99, "de")).toBe("5,99");
    expect(formatChartNumber(0.00001234567, "en")).toBe("0.00001235");
    expect(formatChartNumber(999999999999999, "en")).toBe("999,999,999,999,999");
    expect(formatChartNumber(1e15, "en")).toBe("1E15");
    expect(formatChartNumber(0.000001, "en")).toBe("0.000001");
    expect(formatChartNumber(1e-7, "en")).toBe("1E-7");
    expect(formatChartTicks([1e20, 1.00005e20, 1.0001e20], "en")).toEqual([
      "1E20",
      "1.00005E20",
      "1.0001E20",
    ]);
  });
});
