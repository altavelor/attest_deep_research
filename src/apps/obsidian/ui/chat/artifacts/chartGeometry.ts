import type { ChartArtifact } from "@core/media";

export const CHART_WIDTH = { min: 240, max: 680, unmeasured: 640 } as const;

const MAX_TICK_STEPS = 100;
const VALUE_TICK_COUNT = 4;
const WIDE_CHARACTER_START = 0x2e80;
const NARROW_CHARACTER_WIDTH = 0.62;
const PLAIN_NOTATION = { from: 1e-6, below: 1e15 } as const;
const MAX_FRACTION_DIGITS = 15;
const ISO_DATE = /^([12]\d{3})(?:-(\d{2})(?:-(\d{2}))?)?$/u;

/** Returns ascending multiples of 1, 2 or 5 × 10ⁿ that enclose the range, about `count` steps apart. */
export function niceTicks(min: number, max: number, count: number): number[] {
  const padding = min === max ? Math.abs(min) / 10 || 1 : 0;
  const low = clampFinite(Math.min(min, max) - padding);
  const high = clampFinite(Math.max(min, max) + padding);
  const rawStep = (high - low) / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = magnitude * ([1, 2, 5].find((factor) => factor * magnitude >= rawStep) ?? 10);
  const first = Math.floor(low / step + 1e-9);
  const steps = Math.ceil(high / step - 1e-9) - first;
  if (!(steps > 0 && steps <= MAX_TICK_STEPS)) return [low, high];
  const ticks = Array.from({ length: steps + 1 }, (_, index) =>
    Number(((first + index) * step).toPrecision(15)),
  );
  return ticks.every(Number.isFinite) ? ticks : [low, high];
}

function clampFinite(value: number): number {
  return Math.min(Number.MAX_VALUE, Math.max(-Number.MAX_VALUE, value));
}

/** Places a value on a 0–1 axis between two bounds without overflowing on extreme magnitudes. */
export function axisFraction(value: number, low: number, high: number): number {
  const span = high / 2 - low / 2;
  return span > 0 ? (value / 2 - low / 2) / span : 0;
}

export function isScientific(value: number): boolean {
  const magnitude = Math.abs(value);
  return magnitude !== 0 && (magnitude < PLAIN_NOTATION.from || magnitude >= PLAIN_NOTATION.below);
}

/** Writes a number for a chart label in the locale's digits, keeping small values readable. */
export function formatChartNumber(value: number, locale: string): string {
  const options: Intl.NumberFormatOptions = isScientific(value)
    ? { notation: "scientific", maximumFractionDigits: 3 }
    : value !== 0 && Math.abs(value) < 1
      ? { maximumSignificantDigits: 4 }
      : { maximumFractionDigits: 4 };
  return new Intl.NumberFormat(locale, options).format(value + 0);
}

/** Writes axis ticks with as many fraction digits as their step needs to keep them apart. */
export function formatChartTicks(ticks: readonly number[], locale: string): string[] {
  const exponent = (value: number): number => Math.floor(Math.log10(Math.abs(value)) + 1e-9);
  const step = ticks[1] - ticks[0];
  return ticks.map((tick) => {
    if (tick === 0 || !(step > 0 && Number.isFinite(step))) return formatChartNumber(tick, locale);
    const scientific = isScientific(tick);
    const digits = (scientific ? exponent(tick) : 0) - exponent(step);
    return new Intl.NumberFormat(locale, {
      notation: scientific ? "scientific" : "standard",
      maximumFractionDigits: Math.min(MAX_FRACTION_DIGITS, Math.max(0, digits)),
    }).format(tick);
  });
}

export function chartCategories(chart: ChartArtifact): string[] {
  const labels = chart.series.flatMap((series) => series.points.map((point) => String(point.x)));
  return [...new Set(labels)];
}

export function valueTicks(chart: ChartArtifact): number[] {
  const values = chart.series.flatMap((series) => series.points.map((point) => point.y));
  return niceTicks(Math.min(...values), Math.max(...values), VALUE_TICK_COUNT);
}

/** True when a positional value axis starts or ends away from zero, which a reader has to be told. */
export function axisSkipsZero(chart: ChartArtifact): boolean {
  const ticks = valueTicks(chart);
  return ticks[0] > 0 || ticks[ticks.length - 1] < 0;
}

function timeValue(label: string): number | undefined {
  const match = ISO_DATE.exec(label);
  if (!match) return undefined;
  const [year, month, day] = [match[1], match[2] ?? "1", match[3] ?? "1"].map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  const start = Date.UTC(year, 0, 1);
  return year + (date.getTime() - start) / (Date.UTC(year + 1, 0, 1) - start);
}

export interface HorizontalDomain {
  kind: "time" | "number" | "band";
  categories: string[];
  positionOf(category: string): number;
}

/**
 * Places categories on a 0–1 axis: proportionally when all are years or ISO dates, or when a
 * scatter has only numeric x, and in even bands otherwise.
 */
export function horizontalDomain(chart: ChartArtifact): HorizontalDomain {
  const categories = chartCategories(chart);
  const isTime = categories.every((category) => timeValue(category) !== undefined);
  const isNumber =
    !isTime &&
    chart.chartType === "scatter" &&
    chart.series.every((series) => series.points.every((point) => typeof point.x === "number"));
  if (!isTime && !isNumber) {
    return {
      kind: "band",
      categories,
      positionOf: (category) => (categories.indexOf(category) + 0.5) / categories.length,
    };
  }
  const valueOf = (category: string): number => (isTime ? timeValue(category)! : Number(category));
  const sorted = [...categories].sort((left, right) => valueOf(left) - valueOf(right));
  const low = valueOf(sorted[0]);
  const high = valueOf(sorted[sorted.length - 1]);
  return {
    kind: isTime ? "time" : "number",
    categories: sorted,
    positionOf: (category) => (high > low ? axisFraction(valueOf(category), low, high) : 0.5),
  };
}

/** Estimates rendered width, because labels are laid out before the SVG is attached. */
export function textWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const character of text) {
    units += character.codePointAt(0)! >= WIDE_CHARACTER_START ? 1 : NARROW_CHARACTER_WIDTH;
  }
  return units * fontSize;
}

/** Breaks a label into at most `maxLines` lines, ending the last one with an ellipsis if cut. */
export function wrapLabel(
  label: string,
  maxWidth: number,
  fontSize: number,
  maxLines = 2,
): { lines: string[]; truncated: boolean } {
  const lines: string[] = [];
  let rest = Array.from(label);
  while (rest.length > 0 && lines.length < maxLines) {
    let fits = rest.length;
    while (fits > 1 && textWidth(rest.slice(0, fits).join(""), fontSize) > maxWidth) fits -= 1;
    if (fits === rest.length) {
      lines.push(rest.join(""));
      return { lines, truncated: false };
    }
    if (lines.length === maxLines - 1) {
      lines.push(
        `${rest
          .slice(0, Math.max(1, fits - 1))
          .join("")
          .trimEnd()}…`,
      );
      break;
    }
    const space = rest.lastIndexOf(" ", fits);
    const end = space > 0 ? space : fits;
    lines.push(rest.slice(0, end).join(""));
    rest = rest.slice(space > 0 ? end + 1 : end);
  }
  return { lines, truncated: rest.length > 0 };
}
