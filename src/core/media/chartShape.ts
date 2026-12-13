import { artifactMarkdown } from "./artifactMarkdown";
import { ARTIFACT_LIMITS } from "./artifactGuards";
import type { AnswerArtifact, ChartArtifact } from "./artifacts";
import type { MetricsArtifact } from "./blockTypes";

const MAX_CARD_BARS = 3;
const MAX_WIDE_SPREAD_CARD_BARS = 6;
const WIDE_SPREAD_RATIO = 20;
const MAX_CARD_LINE_CATEGORIES = 4;
const MIN_SCATTER_POINTS = 8;

/**
 * Picks the form that reads a chart best: the chart itself, metric cards when it holds too few
 * values to plot, or a Markdown table when a plot of them would mislead.
 */
export function shapeChart(chart: ChartArtifact): AnswerArtifact | { table: string } {
  const points = chart.series.flatMap((series) => series.points);
  const categories = new Set(points.map((point) => String(point.x))).size;
  const single = chart.series.length === 1;
  if (chart.chartType === "bar" && single) {
    const few =
      categories <= MAX_CARD_BARS ||
      (categories <= MAX_WIDE_SPREAD_CARD_BARS && spread(chart) > WIDE_SPREAD_RATIO);
    return few ? metricCards(chart) : chart;
  }
  if (chart.chartType === "line" && categories <= MAX_CARD_LINE_CATEGORIES) {
    return single ? metricCards(chart) : { table: chartFallbackTable(chart) };
  }
  if (chart.chartType === "scatter" && points.length < MIN_SCATTER_POINTS) {
    return { table: chartFallbackTable(chart) };
  }
  return chart;
}

/**
 * Writes a chart that will not be drawn as Markdown with its values unrounded, its value unit joined
 * to the subtitle and the category column left unnamed when the chart does not name it.
 */
export function chartFallbackTable(chart: ChartArtifact): string {
  const subtitle = [chart.subtitle, chart.yLabel].filter(Boolean).join(" · ");
  const written = { ...chart, ...(subtitle ? { subtitle } : {}), xLabel: chart.xLabel ?? "" };
  return artifactMarkdown(written, String);
}

/** Returns the largest value over the smallest, or zero unless every value is positive. */
function spread(chart: ChartArtifact): number {
  const values = chart.series.flatMap((series) => series.points.map((point) => point.y));
  const smallest = Math.min(...values);
  return smallest > 0 ? Math.max(...values) / smallest : 0;
}

function metricCards(chart: ChartArtifact): MetricsArtifact {
  const subtitle = [chart.subtitle, chart.caption]
    .filter(Boolean)
    .join(" · ")
    .slice(0, ARTIFACT_LIMITS.subtitleLength);
  return {
    type: "metrics",
    id: chart.id,
    title: chart.title,
    ...(subtitle ? { subtitle } : {}),
    items: chart.series[0]!.points.map(({ x, y }) => ({
      label: String(x),
      value: y,
      ...(chart.yLabel ? { unit: chart.yLabel } : {}),
      ...(String(x) === chart.highlight ? { current: true } : {}),
    })),
    ...(chart.citationIds ? { citationIds: chart.citationIds } : {}),
  };
}
