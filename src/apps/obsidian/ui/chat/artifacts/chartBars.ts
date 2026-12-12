import type { ChartArtifact } from "@core/media";
import { chartCategories, formatChartNumber, textWidth } from "./chartGeometry";
import {
  drawAxisHeader,
  drawLegend,
  FONT_SIZE,
  labelColumnWidth,
  labelLines,
  LINE_HEIGHT,
  SERIES_SHAPES,
  svgElement,
  svgLabel,
  svgText,
  svgTitle,
  type ChartFrame,
} from "./chartSvg";

const ROW_GAP = 10;
const BAR_GAP = 3;
const LABEL_GAP = 10;
const MIN_PLOT_WIDTH = 40;
const MIN_LABEL_WIDTH = 48;

export interface BarRow {
  label: string;
  marks: Array<{ series: number; value: number; text: string; hint: string }>;
}

/**
 * Draws one horizontal bar per mark from a shared zero line, negative values to its left, and
 * returns the bottom edge.
 */
export function drawBarRows(
  svg: SVGElement,
  rows: readonly BarRow[],
  options: { width: number; top: number; seriesCount: number; highlight?: string },
): number {
  const marks = rows.flatMap((row) => row.marks);
  const low = Math.min(0, ...marks.map((mark) => mark.value));
  const high = Math.max(0, ...marks.map((mark) => mark.value));
  const before = valueWidth(marks.filter((mark) => mark.value < 0));
  const after = valueWidth(marks.filter((mark) => mark.value >= 0));
  const labelWidth = Math.min(
    labelColumnWidth(
      rows.map((row) => row.label),
      options.width,
    ),
    Math.max(MIN_LABEL_WIDTH, options.width - before - after - LABEL_GAP - MIN_PLOT_WIDTH),
  );
  const left = labelWidth + LABEL_GAP + before;
  const plotWidth = Math.max(MIN_PLOT_WIDTH, options.width - left - after);
  const xFor = (value: number): number => left + ((value - low) / (high - low || 1)) * plotWidth;
  const thickness = options.seriesCount === 1 ? 18 : 12;
  const barsHeight = options.seriesCount * (thickness + BAR_GAP) - BAR_GAP;
  const highlighted =
    options.seriesCount === 1 && rows.some((row) => row.label === options.highlight);

  let y = options.top;
  for (const row of rows) {
    const textHeight = labelLines(row.label, labelWidth) * LINE_HEIGHT;
    const height = Math.max(barsHeight, textHeight);
    svgLabel(svg, row.label, 0, y + (height - textHeight) / 2, labelWidth);
    const emphasis = !highlighted
      ? ""
      : row.label === options.highlight
        ? " is-highlighted"
        : " is-muted";
    for (const mark of row.marks) {
      const barY = y + (height - barsHeight) / 2 + mark.series * (thickness + BAR_GAP);
      const end = xFor(mark.value);
      const group = svgElement(svg, "g", {
        class: `attest-chart__series is-series-${mark.series}`,
      });
      const bar = svgElement(group, "rect", {
        class: `attest-chart__bar${emphasis}`,
        x: Math.min(end, xFor(0)),
        y: barY,
        width: mark.value === 0 ? 0 : Math.max(1, Math.abs(end - xFor(0))),
        height: thickness,
        rx: 2,
      });
      svgTitle(bar, mark.hint);
      const negative = mark.value < 0;
      svgText(
        group,
        mark.text,
        "attest-chart__value",
        end + (negative ? -5 : 5),
        barY + thickness / 2 + 4.5,
        negative ? "end" : "start",
      );
    }
    y += height + ROW_GAP;
  }
  const bottom = y - ROW_GAP;
  if (low < 0) {
    svgElement(svg, "line", {
      class: "attest-chart__zero",
      x1: xFor(0),
      x2: xFor(0),
      y1: options.top,
      y2: bottom,
    });
  }
  return bottom;
}

function valueWidth(marks: BarRow["marks"]): number {
  if (marks.length === 0) return 0;
  return Math.ceil(Math.max(...marks.map((mark) => textWidth(mark.text, FONT_SIZE.label)))) + 8;
}

export function drawBarChart(svg: SVGElement, chart: ChartArtifact, frame: ChartFrame): number {
  let top = drawAxisHeader(svg, chart.xLabel, chart.yLabel, frame.width);
  if (chart.series.length > 1) {
    const items = chart.series.map((series, index) => ({
      label: series.name,
      series: index,
      shape: SERIES_SHAPES[1],
    }));
    top += drawLegend(svg, items, top, frame.width) + ROW_GAP;
  }
  const rows = chartCategories(chart).map((label) => ({
    label,
    marks: chart.series.flatMap((series, index) => {
      const point = series.points.find((candidate) => String(candidate.x) === label);
      if (!point) return [];
      const text = formatChartNumber(point.y, frame.locale);
      const name = chart.series.length > 1 ? `${label} · ${series.name}` : label;
      return [{ series: index, value: point.y, text, hint: `${name}: ${text}` }];
    }),
  }));
  return drawBarRows(svg, rows, {
    width: frame.width,
    top,
    seriesCount: chart.series.length,
    highlight: chart.highlight,
  });
}
