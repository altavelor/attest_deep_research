import type { ChartArtifact } from "@core/media";
import {
  axisFraction,
  formatChartNumber,
  formatChartTicks,
  horizontalDomain,
  textWidth,
  valueTicks,
  type HorizontalDomain,
} from "./chartGeometry";
import {
  drawAxisHeader,
  drawAxisLabels,
  drawLegend,
  drawMarker,
  svgAxisName,
  FONT_SIZE,
  LINE_HEIGHT,
  SERIES_DASHES,
  SERIES_SHAPES,
  svgElement,
  svgText,
  svgTitle,
  type ChartFrame,
} from "./chartSvg";

const EDGE_INSET = 8;

interface PlottedPoint {
  category: string;
  value: number;
  x: number;
  y: number;
}

/** Draws a line or scatter chart over a nice value scale and returns its height. */
export function drawLines(svg: SVGElement, chart: ChartArtifact, frame: ChartFrame): number {
  const format = (value: number): string => formatChartNumber(value, frame.locale);
  const domain = horizontalDomain(chart);
  const ticks = valueTicks(chart);
  const low = ticks[0];
  const high = ticks[ticks.length - 1];
  const tickTexts = formatChartTicks(ticks, frame.locale);
  const tickWidth = Math.max(...tickTexts.map((text) => textWidth(text, FONT_SIZE.tick)));
  const left = Math.min(Math.ceil(tickWidth) + 8, frame.width * 0.65);
  const right = frame.width - EDGE_INSET;
  const height = Math.min(240, Math.max(150, Math.round(frame.width * 0.36)));
  const xFor = (category: string): number =>
    left + EDGE_INSET + domain.positionOf(category) * (right - left - EDGE_INSET * 2);

  let top = drawAxisHeader(svg, chart.yLabel, undefined, frame.width);
  const series = chart.series.map((entry) => ({
    name: entry.name,
    points: domain.categories.flatMap((category) => {
      const point = entry.points.find((candidate) => String(candidate.x) === category);
      return point ? [{ category, value: point.y, x: xFor(category), y: 0 }] : [];
    }),
  }));
  if (series.length > 1) {
    const items = series.map((entry, index) => ({
      label: `${entry.name}: ${format(entry.points[entry.points.length - 1].value)}`,
      series: index,
      shape: SERIES_SHAPES[index],
    }));
    top += drawLegend(svg, items, top, frame.width) + EDGE_INSET;
  }
  top += LINE_HEIGHT;
  const bottom = top + height;
  const yFor = (value: number): number => bottom - axisFraction(value, low, high) * height;

  const axes = svgElement(svg, "g", { class: "attest-chart__axes" });
  for (const [index, tick] of ticks.entries()) {
    const y = yFor(tick);
    const zero = tick === 0 && low < 0 && high > 0;
    svgElement(axes, "line", {
      class: zero ? "attest-chart__zero" : "attest-chart__grid",
      x1: left,
      x2: right,
      y1: y,
      y2: y,
    });
    svgText(axes, tickTexts[index], "attest-chart__tick", left - 6, y + 4, "end");
  }

  series.forEach((entry, index) => {
    const points = entry.points.map((point) => ({ ...point, y: yFor(point.value) }));
    const group = svgElement(svg, "g", { class: `attest-chart__series is-series-${index}` });
    if (chart.chartType === "line") {
      svgElement(group, "polyline", {
        class: "attest-chart__line",
        pathLength: 1,
        points: points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" "),
        "stroke-dasharray": SERIES_DASHES[index],
      });
    }
    for (const point of points) {
      const marker = drawMarker(group, SERIES_SHAPES[index], point.x, point.y);
      const name = series.length > 1 ? `${entry.name} · ${point.category}` : point.category;
      svgTitle(marker, `${name}: ${format(point.value)}`);
    }
    if (series.length === 1) {
      drawPointLabels(group, points, frame, { left, right: frame.width, bottom });
    }
  });

  drawAxisLabels(
    svg,
    domain.categories.map((category) => ({
      x: xFor(category),
      text: axisText(category, domain, frame.locale),
    })),
    bottom + LINE_HEIGHT,
    frame.width,
  );
  if (!chart.xLabel) return bottom + LINE_HEIGHT + 4;
  svgAxisName(
    svg,
    chart.xLabel,
    (left + right) / 2,
    bottom + LINE_HEIGHT * 2,
    right - left,
    "middle",
  );
  return bottom + LINE_HEIGHT * 2 + 4;
}

function axisText(category: string, domain: HorizontalDomain, locale: string): string {
  return domain.kind === "number" ? formatChartNumber(Number(category), locale) : category;
}

/** Labels the last, first, highest and lowest points, leaving out any that would overlap. */
function drawPointLabels(
  group: SVGElement,
  points: readonly PlottedPoint[],
  frame: ChartFrame,
  plot: { left: number; right: number; bottom: number },
): void {
  const highest = points.reduce((best, point) => (point.value > best.value ? point : best));
  const lowest = points.reduce((best, point) => (point.value < best.value ? point : best));
  const placed: Array<{ left: number; right: number; y: number }> = [];
  for (const point of new Set([points[points.length - 1], points[0], highest, lowest])) {
    const text = formatChartNumber(point.value, frame.locale);
    const width = textWidth(text, FONT_SIZE.label);
    const left = Math.min(Math.max(plot.left, point.x - width / 2), plot.right - width);
    const below = point === lowest && point !== highest && point.y + 18 < plot.bottom;
    const y = below ? point.y + 18 : point.y - 9;
    const overlaps = placed.some(
      (box) => left < box.right && left + width > box.left && Math.abs(y - box.y) < FONT_SIZE.label,
    );
    if (overlaps) continue;
    placed.push({ left, right: left + width, y });
    svgText(group, text, "attest-chart__value", left, y);
  }
}
