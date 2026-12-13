import { textWidth, wrapLabel } from "./chartGeometry";

export const SVG_NS = "http://www.w3.org/2000/svg";

export const FONT_SIZE = { label: 13, legend: 12, tick: 11 } as const;
export const LINE_HEIGHT = 16;

export const SERIES_SHAPES = ["circle", "square", "triangle", "diamond"] as const;
export const SERIES_DASHES = ["", "6 3", "2 3", "10 3 2 3"] as const;

const SWATCH_WIDTH = 16;
const LEGEND_GAP = 16;

export type MarkerShape = (typeof SERIES_SHAPES)[number] | "hollow";

export interface ChartFrame {
  width: number;
  locale: string;
}

export function svgElement(
  parent: SVGElement,
  tag: string,
  attributes: Record<string, string | number> = {},
): SVGElement {
  const node = parent.ownerDocument.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, String(value));
  }
  parent.appendChild(node);
  return node;
}

export function svgTitle(parent: SVGElement, text: string): void {
  svgElement(parent, "title").textContent = text;
}

export function svgText(
  parent: SVGElement,
  text: string,
  cls: string,
  x: number,
  y: number,
  anchor: "start" | "middle" | "end" = "start",
): SVGElement {
  const node = svgElement(parent, "text", { class: cls, x, y, "text-anchor": anchor });
  node.textContent = text;
  return node;
}

/** Draws a wrapped label from its top edge, keeping the full text as a tooltip when it was cut. */
export function svgLabel(
  parent: SVGElement,
  label: string,
  x: number,
  top: number,
  width: number,
  cls: string = "attest-chart__label",
): number {
  const { lines, truncated } = wrapLabel(label, width, FONT_SIZE.label);
  const node = svgElement(parent, "text", { class: cls, x, y: top + LINE_HEIGHT - 4 });
  lines.forEach((line, index) => {
    svgElement(node, "tspan", { x, dy: index === 0 ? 0 : LINE_HEIGHT }).textContent = line;
  });
  if (truncated) svgTitle(node, label);
  return lines.length * LINE_HEIGHT;
}

export function labelLines(label: string, width: number): number {
  return wrapLabel(label, width, FONT_SIZE.label).lines.length;
}

export function labelColumnWidth(labels: readonly string[], width: number): number {
  const widest = Math.max(...labels.map((label) => textWidth(label, FONT_SIZE.label)));
  return Math.ceil(Math.min(widest, width * 0.38));
}

/** Markers carry a per-series shape so series stay distinguishable without colour. */
export function drawMarker(
  parent: SVGElement,
  shape: MarkerShape,
  x: number,
  y: number,
): SVGElement {
  const cls = "attest-chart__marker";
  if (shape === "circle") return svgElement(parent, "circle", { class: cls, cx: x, cy: y, r: 4 });
  if (shape === "hollow") {
    return svgElement(parent, "circle", { class: `${cls} is-hollow`, cx: x, cy: y, r: 4 });
  }
  if (shape === "square") {
    return svgElement(parent, "rect", { class: cls, x: x - 4, y: y - 4, width: 8, height: 8 });
  }
  const points =
    shape === "triangle"
      ? `${x},${y - 5} ${x + 5},${y + 4} ${x - 5},${y + 4}`
      : `${x},${y - 5} ${x + 5},${y} ${x},${y + 5} ${x - 5},${y}`;
  return svgElement(parent, "polygon", { class: cls, points });
}

export interface LegendItem {
  label: string;
  series: number;
  shape: MarkerShape;
}

/** Draws a wrapping legend inside the SVG, so a copied picture keeps it, and returns its height. */
export function drawLegend(
  svg: SVGElement,
  items: readonly LegendItem[],
  top: number,
  width: number,
): number {
  let x = 0;
  let y = top;
  let rowHeight = LINE_HEIGHT;
  for (const item of items) {
    const available = width - SWATCH_WIDTH;
    const itemWidth = SWATCH_WIDTH + Math.min(textWidth(item.label, FONT_SIZE.label), available);
    if (x > 0 && x + itemWidth > width) {
      x = 0;
      y += rowHeight + 4;
      rowHeight = LINE_HEIGHT;
    }
    const group = svgElement(svg, "g", {
      class: `attest-chart__legend-item is-series-${item.series}`,
    });
    drawMarker(group, item.shape, x + 5, y + LINE_HEIGHT / 2);
    const height = svgLabel(
      group,
      item.label,
      x + SWATCH_WIDTH,
      y,
      available,
      "attest-chart__legend-text",
    );
    rowHeight = Math.max(rowHeight, height);
    x += itemWidth + LEGEND_GAP;
  }
  return y + rowHeight - top;
}

/**
 * Writes labels along a horizontal axis, skipping those that would overlap; the first and the last
 * stay whenever both fit.
 */
export function drawAxisLabels(
  svg: SVGElement,
  labels: ReadonlyArray<{ x: number; text: string }>,
  y: number,
  width: number,
  maxWidth: number = width / 4,
): void {
  const placed: Array<{ text: string; title: string; start: number; end: number }> = [];
  labels.forEach((label, index) => {
    const { lines, truncated } = wrapLabel(label.text, maxWidth, FONT_SIZE.tick, 1);
    const text = lines[0] ?? "";
    const length = textWidth(text, FONT_SIZE.tick);
    const start = Math.min(Math.max(0, label.x - length / 2), width - length);
    const next = { text, title: truncated ? label.text : "", start, end: start + length };
    const overlaps = (): boolean => placed.length > 0 && start < placed[placed.length - 1].end + 6;
    if (index === labels.length - 1) {
      while (placed.length > 1 && overlaps()) placed.pop();
    }
    if (!overlaps()) placed.push(next);
  });
  for (const label of placed) {
    const node = svgText(svg, label.text, "attest-chart__tick", label.start, y);
    if (label.title) svgTitle(node, label.title);
  }
}

/** Writes a one-line axis name, cut to the width with the full text as a tooltip. */
export function svgAxisName(
  parent: SVGElement,
  name: string,
  x: number,
  y: number,
  width: number,
  anchor: "start" | "middle" | "end",
): void {
  const { lines, truncated } = wrapLabel(name, width, FONT_SIZE.tick, 1);
  const node = svgText(parent, lines[0], "attest-chart__axis-label", x, y, anchor);
  if (truncated) svgTitle(node, name);
}

/** Writes the unit line above a chart: the category axis on the left, the value axis on the right. */
export function drawAxisHeader(
  svg: SVGElement,
  xLabel: string | undefined,
  yLabel: string | undefined,
  width: number,
): number {
  const half = width / 2 - 4;
  if (xLabel) svgAxisName(svg, xLabel, 0, 12, half, "start");
  if (yLabel) svgAxisName(svg, yLabel, width, 12, half, "end");
  return xLabel || yLabel ? 22 : 0;
}
