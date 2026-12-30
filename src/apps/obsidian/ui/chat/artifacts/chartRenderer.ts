import { chartDataTable, isDumbbellShaped, type ChartArtifact } from "@core/media";
import type { Translate } from "@adapters/i18n";
import { indexMotionParts } from "./artifactMotion";
import { drawBarChart } from "./chartBars";
import { copyChart } from "./chartCopy";
import { drawDumbbell } from "./chartDumbbell";
import { axisSkipsZero, CHART_WIDTH } from "./chartGeometry";
import { drawLines } from "./chartLines";
import { drawShares } from "./chartShares";
import { SVG_NS, type ChartFrame } from "./chartSvg";

export interface ChartRenderOptions {
  t: Translate;
  locale: string;
}

const resizeObservers = new WeakMap<Element, ResizeObserver>();

export function renderChartArtifact(
  containerEl: HTMLElement,
  chart: ChartArtifact,
  { t, locale }: ChartRenderOptions,
): HTMLElement {
  const figure = containerEl.createEl("figure", { cls: "attest-artifact attest-chart" });
  figure.createEl("figcaption", { cls: "attest-artifact__title", text: chart.title });
  if (chart.subtitle) {
    figure.createDiv({ cls: "attest-artifact__subtitle", text: chart.subtitle });
  }

  const plot = figure.createDiv({ cls: "attest-chart__plot" });
  const probe = plot.createDiv({ cls: "attest-chart__probe" });
  const svg = plot.ownerDocument.createElementNS(SVG_NS, "svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("class", "attest-chart__svg");
  svg.setAttribute("direction", "ltr");
  plot.appendChild(svg);

  const axisNote = skipsZero(chart) ? t("chat.artifact.chart.nonZeroAxis") : "";
  svg.setAttribute("aria-label", [chartAriaLabel(chart, t), axisNote].filter(Boolean).join(" "));

  const draw = (width: number): void => {
    svg.replaceChildren();
    const height = drawChart(svg, chart, { width, locale });
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    indexMotionParts(svg);
  };
  draw(CHART_WIDTH.unmeasured);
  redrawOnResize(probe, draw);

  for (const note of [chart.caption, axisNote]) {
    if (note) figure.createDiv({ cls: "attest-artifact__caption", text: note });
  }

  const actions = figure.createDiv({ cls: "attest-chart__actions" });
  const details = actions.createEl("details", { cls: "attest-chart__data" });
  details.createEl("summary", { text: t("chat.artifact.chart.data") });
  renderDataTable(details, chart);
  const copy = actions.createEl("button", {
    cls: "attest-chart__copy",
    text: t("chat.artifact.chart.copy"),
    type: "button",
  });
  copy.addEventListener("click", () => void copyChart(svg, chart, t));
  return figure;
}

/** Disconnects the width observers of every chart inside a region that is being removed. */
export function disposeChartArtifacts(containerEl: HTMLElement): void {
  for (const probe of containerEl.querySelectorAll(".attest-chart__probe")) {
    resizeObservers.get(probe)?.disconnect();
    resizeObservers.delete(probe);
  }
}

/** Watches a zero-height probe, so redrawing never changes the size that is being observed. */
function redrawOnResize(probe: HTMLElement, draw: (width: number) => void): void {
  const Observer = probe.ownerDocument.defaultView?.ResizeObserver;
  if (!Observer) return;
  let drawn: number = CHART_WIDTH.unmeasured;
  const observer = new Observer((entries) => {
    const measured = Math.round(entries[entries.length - 1]?.contentRect.width ?? 0);
    if (measured <= 0) return;
    const width = Math.min(CHART_WIDTH.max, Math.max(CHART_WIDTH.min, measured));
    if (width === drawn) return;
    drawn = width;
    draw(width);
  });
  observer.observe(probe);
  resizeObservers.set(probe, observer);
}

function isDumbbell(chart: ChartArtifact): boolean {
  return chart.variant === "dumbbell" && isDumbbellShaped(chart.chartType, chart.series);
}

function skipsZero(chart: ChartArtifact): boolean {
  const positional = chart.chartType === "line" || chart.chartType === "scatter";
  return (positional || isDumbbell(chart)) && axisSkipsZero(chart);
}

function drawChart(svg: SVGSVGElement, chart: ChartArtifact, frame: ChartFrame): number {
  if (chart.chartType === "pie") return drawShares(svg, chart, frame);
  if (chart.chartType !== "bar") return drawLines(svg, chart, frame);
  return isDumbbell(chart) ? drawDumbbell(svg, chart, frame) : drawBarChart(svg, chart, frame);
}

function chartAriaLabel(chart: ChartArtifact, t: Translate): string {
  return t("chat.artifact.chart.aria", {
    type: chart.chartType,
    title: chart.title,
    series: chart.series.map((series) => series.name).join(", "),
  });
}

/** The text equivalent of the figure; also what the note export writes. */
function renderDataTable(containerEl: HTMLElement, chart: ChartArtifact): void {
  const rows = chartDataTable(chart)
    .split("\n")
    .filter((_, index) => index !== 1)
    .map((row) =>
      row
        .slice(1, -1)
        .split(" | ")
        .map((cell) => cell.trim().replace(/\\\|/g, "|")),
    );
  const table = containerEl.createEl("table", { cls: "attest-chart__table" });
  const head = table.createEl("thead").createEl("tr");
  for (const cell of rows[0] ?? []) head.createEl("th", { text: cell });
  const body = table.createEl("tbody");
  for (const row of rows.slice(1)) {
    const tr = body.createEl("tr");
    for (const cell of row) tr.createEl("td", { text: cell });
  }
}
