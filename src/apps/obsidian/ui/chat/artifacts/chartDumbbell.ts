import type { ChartArtifact } from "@core/media";
import {
  axisFraction,
  chartCategories,
  formatChartNumber,
  formatChartTicks,
  textWidth,
  valueTicks,
} from "./chartGeometry";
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
 * "a → b" column moves under the track, on two lines if need be, when the chart is too narrow.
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
    const parts = [format(from), format(to)];
    return { label, from, to, parts, text: parts.join(" → ") };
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
  const xFor = (value: number): number =>
    left + axisFraction(value, ticks[0], ticks[ticks.length - 1]) * (right - left);

  for (const row of rows) {
    const textHeight = labelLines(row.label, labelWidth) * LINE_HEIGHT;
    const textLines =
      inline || textWidth(row.text, FONT_SIZE.label) <= frame.width
        ? [row.text]
        : [`${row.parts[0]} →`, row.parts[1]];
    const widest = Math.max(...textLines.map((line) => textWidth(line, FONT_SIZE.label)));
    const textLeft = Math.max(0, Math.min(left - DOT_INSET, frame.width - widest));
    const upperHeight = !inline && textLeft >= labelWidth ? LINE_HEIGHT : textHeight;
    const height = inline
      ? textHeight
      : Math.max(textHeight, upperHeight + LINE_HEIGHT * textLines.length);
    const y = top + (inline ? height : LINE_HEIGHT) / 2;
    svgLabel(svg, row.label, 0, inline ? top + (height - textHeight) / 2 : top, labelWidth);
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
      textLines.forEach((line, index) => {
        const baseline = top + upperHeight + LINE_HEIGHT * (index + 1) - 4;
        svgText(group, line, "attest-chart__value", textLeft, baseline);
      });
    }
    top += height + ROW_GAP;
  }
  const tickTexts = formatChartTicks(ticks, frame.locale);
  drawAxisLabels(
    svg,
    ticks.map((tick, index) => ({ x: xFor(tick), text: tickTexts[index] })),
    top + FONT_SIZE.tick,
    frame.width,
    frame.width,
  );
  return top + LINE_HEIGHT;
}
