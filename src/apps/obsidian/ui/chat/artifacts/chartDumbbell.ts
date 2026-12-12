import type { ChartArtifact } from "@core/media";
import { chartCategories, formatChartNumber, textWidth, valueTicks } from "./chartGeometry";
import {
  drawAxisHeader,
  drawAxisLabels,
  drawLegend,
  drawMarker,
  FONT_SIZE,
  labelColumnWidth,
  labelLines,
  LINE_HEIGHT,
  svgElement,
  svgLabel,
  svgText,
  svgTitle,
  type ChartFrame,
} from "./chartSvg";

const ROW_GAP = 10;
const LABEL_GAP = 10;
const DOT_INSET = 6;

/**
 * Draws each category as a hollow "before" dot, a filled "after" dot and their connector. The
 * "a → b" column moves under the track when the chart is too narrow for it.
 */
export function drawDumbbell(svg: SVGElement, chart: ChartArtifact, frame: ChartFrame): number {
  const format = (value: number): string => formatChartNumber(value, frame.locale);
  let top = drawAxisHeader(svg, chart.xLabel, chart.yLabel, frame.width);
  const legend = chart.series.map((series, index) => ({
    label: series.name,
    series: 0,
    shape: index === 0 ? ("hollow" as const) : ("circle" as const),
  }));
  top += drawLegend(svg, legend, top, frame.width) + ROW_GAP;

  const rows = chartCategories(chart).map((label) => {
    const [from, to] = chart.series.map(
      (series) => series.points.find((point) => String(point.x) === label)!.y,
    );
    return { label, from, to, text: `${format(from)} → ${format(to)}` };
  });
  const labelWidth = labelColumnWidth(
    rows.map((row) => row.label),
    frame.width,
  );
  const textColumn =
    Math.ceil(Math.max(...rows.map((row) => textWidth(row.text, FONT_SIZE.label)))) + LABEL_GAP;
  const inline = textColumn <= frame.width * 0.35;
  const left = labelWidth + LABEL_GAP + DOT_INSET;
  const right = frame.width - (inline ? textColumn : 0) - DOT_INSET;
  const ticks = valueTicks(chart);
  const low = ticks[0];
  const span = ticks[ticks.length - 1] - low || 1;
  const xFor = (value: number): number => left + ((value - low) / span) * (right - left);

  for (const row of rows) {
    const textHeight = labelLines(row.label, labelWidth) * LINE_HEIGHT;
    const height = Math.max(textHeight, inline ? LINE_HEIGHT : LINE_HEIGHT * 2);
    const y = top + (inline ? height / 2 : LINE_HEIGHT / 2);
    svgLabel(svg, row.label, 0, top + (height - textHeight) / 2, labelWidth);
    const group = svgElement(svg, "g", { class: "attest-chart__series is-series-0" });
    svgTitle(group, `${row.label}: ${row.text}`);
    svgElement(group, "line", { class: "attest-chart__grid", x1: left, x2: right, y1: y, y2: y });
    svgElement(group, "line", {
      class: "attest-chart__connector",
      x1: xFor(row.from),
      x2: xFor(row.to),
      y1: y,
      y2: y,
    });
    drawMarker(group, "hollow", xFor(row.from), y);
    drawMarker(group, "circle", xFor(row.to), y);
    if (inline) {
      svgText(group, row.text, "attest-chart__value", frame.width, y + 4.5, "end");
    } else {
      svgText(group, row.text, "attest-chart__value", left - DOT_INSET, y + LINE_HEIGHT + 4);
    }
    top += height + ROW_GAP;
  }
  drawAxisLabels(
    svg,
    ticks.map((tick) => ({ x: xFor(tick), text: format(tick) })),
    top + FONT_SIZE.tick,
    frame.width,
  );
  return top + LINE_HEIGHT;
}
