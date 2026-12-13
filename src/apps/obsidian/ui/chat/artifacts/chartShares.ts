import type { ChartArtifact } from "@core/media";
import { formatChartNumber, textWidth } from "./chartGeometry";
import { drawBarRows } from "./chartBars";
import {
  drawAxisHeader,
  drawLegend,
  FONT_SIZE,
  svgElement,
  svgText,
  svgTitle,
  type ChartFrame,
} from "./chartSvg";

const MAX_SEGMENTS = 5;
const SEGMENT_HEIGHT = 30;
const SEGMENT_GAP = 2;

/** Draws a pie artifact as one segmented bar with a legend, or as ranked bars past five slices. */
export function drawShares(svg: SVGElement, chart: ChartArtifact, frame: ChartFrame): number {
  const points = chart.series[0].points;
  const largest = Math.max(...points.map((point) => point.y));
  const total = points.reduce((sum, point) => sum + point.y / largest, 0);
  const percent = new Intl.NumberFormat(frame.locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const slices = points.map((point) => {
    const label = String(point.x);
    const text = formatChartNumber(point.y, frame.locale);
    const fraction = point.y / largest / total;
    const share = percent.format(fraction);
    return { label, value: point.y, fraction, text, share, hint: `${label}: ${text} (${share})` };
  });
  const top = drawAxisHeader(svg, chart.xLabel, chart.yLabel, frame.width);

  if (slices.length > MAX_SEGMENTS) {
    const rows = [...slices]
      .sort((left, right) => right.value - left.value)
      .map(({ label, value, text, hint }) => ({
        label,
        marks: [{ series: 0, value, text, hint }],
      }));
    return drawBarRows(svg, rows, {
      width: frame.width,
      top,
      seriesCount: 1,
      highlight: chart.highlight,
    });
  }

  const visible = slices.filter((slice) => slice.value > 0).length;
  const available = frame.width - SEGMENT_GAP * (visible - 1);
  let x = 0;
  slices.forEach((slice, index) => {
    if (slice.value === 0) return;
    const width = slice.fraction * available;
    const group = svgElement(svg, "g", { class: `attest-chart__series is-series-${index}` });
    const segment = svgElement(group, "rect", {
      class: "attest-chart__segment",
      x,
      y: top,
      width,
      height: SEGMENT_HEIGHT,
      rx: 4,
    });
    svgTitle(segment, slice.hint);
    if (width >= textWidth(slice.share, FONT_SIZE.label) + 16) {
      svgText(group, slice.share, "attest-chart__segment-text", x + 8, top + 20);
    }
    x += width + SEGMENT_GAP;
  });
  const legendTop = top + SEGMENT_HEIGHT + 12;
  const legend = slices.map((slice, index) => ({
    label: slice.hint,
    series: index,
    shape: "square" as const,
  }));
  return legendTop + drawLegend(svg, legend, legendTop, frame.width);
}
