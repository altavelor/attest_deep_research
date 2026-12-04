import { isAnswerArtifact, validateChartInput, type ChartArtifact } from "@core/media";
import { markdownBlockLines } from "../markdownBlockLines";

export const REPORT_CHART_FENCE = "attest-chart";
export const MAX_REPORT_CHARTS = 3;
export const MAX_REPORT_CHART_CHARS = 8_000;

const NUMBER_IN_TEXT =
  /(?<sign>(?<![\p{L}\p{Nd}])[-−])?(?<integer>\d{1,3}(?<separator>[ ,\u00a0\u202f])\d{3}(?!\d)(?:\k<separator>\d{3}(?!\d))*|\d+)(?:[.,](?<fraction>\d+))?/gu;
const BRACKET_TOKEN = /\[[^\[\]\r\n]+\]/gu;
const CAPTION_TOKENS = /(?<! ) *\[[^\[\]\r\n]+\]/gu;

interface ChartFence {
  start: number;
  bodyStart: number;
  container: number;
  lines: string[];
}

/** Removes the writer's chart fences and admits only bounded charts with grounded values. */
export function extractReportCharts(
  markdown: string,
  groundingTexts: readonly string[],
): { markdown: string; charts: ChartArtifact[]; rejected: number } {
  const charts: ChartArtifact[] = [];
  const report: string[] = [];
  let rejected = 0;
  let copied = 0;
  let open: ChartFence | undefined;
  let grounded: Set<number | string> | undefined;

  const finishFence = (end: number, bodyEnd?: number) => {
    if (!open) return;
    report.push(markdown.slice(copied, open.start));
    copied = end;
    const eligible =
      charts.length + rejected < MAX_REPORT_CHARTS &&
      bodyEnd !== undefined &&
      bodyLength(markdown, open.bodyStart, bodyEnd) <= MAX_REPORT_CHART_CHARS;
    const chart = eligible
      ? readChart(
          open.lines.join("\n"),
          (grounded ??= groundingNumbers(groundingTexts)),
          `report-chart-${charts.length + 1}`,
        )
      : undefined;
    if (chart) charts.push(chart);
    else rejected += 1;
    open = undefined;
  };

  for (const line of markdownBlockLines(markdown)) {
    if (open && open.container !== line.container) finishFence(line.start);
    if (open) {
      if (line.fenceEnd) finishFence(line.end, line.start);
      else if (line.end - open.bodyStart <= MAX_REPORT_CHART_CHARS + 2) {
        open.lines.push(line.content);
      }
    } else if (line.fenceStart?.split(/\s+/u, 1)[0] === REPORT_CHART_FENCE) {
      open = { start: line.start, bodyStart: line.end, container: line.container, lines: [] };
    }
  }
  finishFence(markdown.length);
  return { markdown: report.join("") + markdown.slice(copied), charts, rejected };
}

function bodyLength(markdown: string, start: number, end: number): number {
  if (end > start && markdown[end - 1] === "\n") end -= 1;
  if (end > start && markdown[end - 1] === "\r") end -= 1;
  return end - start;
}

function readChart(
  body: string,
  grounded: ReadonlySet<number | string>,
  id: string,
): ChartArtifact | undefined {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;

  const input = json as Record<string, unknown>;
  if (typeof input.caption === "string") input.caption = input.caption.replace(CAPTION_TOKENS, "");
  const validated = validateChartInput(input);
  if (!validated.ok) return undefined;

  const points = validated.value.series.flatMap((series) => series.points);
  if (points.length < 2 || points.some(({ y }) => !grounded.has(numberKey(y)))) return undefined;
  const chart = { ...validated.value, id };
  return isAnswerArtifact(chart) ? chart : undefined;
}

/** Finds whole numeric readings, including both interpretations of an ambiguous comma. */
function groundingNumbers(texts: readonly string[]): Set<number | string> {
  const numbers = new Set<number | string>();
  for (const text of texts) {
    for (const match of text.replace(BRACKET_TOKEN, "\n").matchAll(NUMBER_IN_TEXT)) {
      const { sign, integer, separator, fraction } = match.groups!;
      const digits = separator ? integer.replaceAll(separator, "") : integer;
      const factor = sign ? -1 : 1;
      const value = Number(fraction ? `${digits}.${fraction}` : digits) * factor;
      if (Number.isFinite(value)) numbers.add(numberKey(value));
      if (separator === "," && !fraction) {
        const decimal = Number(`${digits.slice(0, -3)}.${digits.slice(-3)}`) * factor;
        if (Number.isFinite(decimal)) numbers.add(numberKey(decimal));
      }
    }
  }
  return numbers;
}

function numberKey(value: number): number | string {
  return Object.is(value, -0) ? "-0" : value;
}
