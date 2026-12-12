import type { ChartArtifact } from "@core/media";
import { axisFraction, chartCategories, formatChartNumber, textWidth } from "./chartGeometry";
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
 * returns the bottom edge. Labels and values move above the bars when they cannot fit beside them.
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
  const column = labelColumnWidth(
    rows.map((row) => row.label),
    options.width,
  );
  const free = options.width - before - after - LABEL_GAP - MIN_PLOT_WIDTH;
  const stacked = free < Math.min(column, MIN_LABEL_WIDTH);
  const labelWidth = stacked ? options.width : Math.min(column, free);
  const left = stacked ? 0 : labelWidth + LABEL_GAP + before;
  const plotWidth = stacked ? options.width : options.width - left - after;
  const xFor = (value: number): number => left + axisFraction(value, low, high) * plotWidth;
  const thickness = options.seriesCount === 1 ? 18 : 12;
  const valueBand = stacked ? LINE_HEIGHT : 0;
  const slot = valueBand + thickness + BAR_GAP;
  const barsHeight = options.seriesCount * slot - BAR_GAP;
  const highlighted =
    options.seriesCount === 1 && rows.some((row) => row.label === options.highlight);

  const drawZero = (from: number, to: number): void => {
    if (low >= 0) return;
    svgElement(svg, "line", {
      class: "attest-chart__zero",
      x1: xFor(0),
      x2: xFor(0),
      y1: from,
      y2: to,
    });
  };

  let y = options.top;
  for (const row of rows) {
    const textHeight = labelLines(row.label, labelWidth) * LINE_HEIGHT;
    const height = stacked ? textHeight + barsHeight : Math.max(barsHeight, textHeight);
    svgLabel(svg, row.label, 0, stacked ? y : y + (height - textHeight) / 2, labelWidth);
    const barsTop = stacked ? y + textHeight : y + (height - barsHeight) / 2;
    const emphasis = !highlighted
      ? ""
      : row.label === options.highlight
        ? " is-highlighted"
        : " is-muted";
    for (const mark of row.marks) {
      const barY = barsTop + mark.series * slot + valueBand;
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
      if (stacked) {
        drawZero(barY, barY + thickness);
        svgText(group, mark.text, "attest-chart__value", 0, barY - 4);
      } else {
        svgText(
          group,
          mark.text,
          "attest-chart__value",
          end + (negative ? -5 : 5),
          barY + thickness / 2 + 4.5,
          negative ? "end" : "start",
        );
      }
    }
    y += height + ROW_GAP;
  }
  const bottom = y - ROW_GAP;
  if (!stacked) drawZero(options.top, bottom);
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
