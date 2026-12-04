import {
  isAnswerArtifact,
  REPORT_CHART_ID_PREFIX,
  validateChartInput,
  type ChartArtifact,
} from "@core/media";
import { isCitationHandle } from "../citationTokens";
import { markdownBlockLines, type MarkdownBlockLine } from "../markdownBlockLines";

export const REPORT_CHART_FENCE = "attest-chart";
export const MAX_REPORT_CHARTS = 3;
export const MAX_REPORT_CHART_CHARS = 8_000;

const NUMBER_IN_TEXT =
  /(?<sign>(?<![\p{L}\p{Nd}])[-−])?(?<integer>\d{1,3}(?<separator>[ ,\u00a0\u202f])\d{3}(?!\d)(?:\k<separator>\d{3}(?!\d))*|\d+)(?:[.,](?<fraction>\d+))?/gu;
const JSON_STRING_OR_NUMBER =
  /"(?:\\.|[^"\\])*"|(?<literal>(?<sign>-?)(?<integer>0|[1-9]\d*)(?:\.(?<fraction>\d+))?(?:[eE](?<exponent>[+-]?\d+))?)/gu;
const BRACKET_TOKEN = /\[([^\[\]\r\n]+)\]/gu;
const SHORT_CITATION = /^s\d+(?:r\d+)?(?:[ ,]+s\d+(?:r\d+)?)*$/iu;
const NUMERIC_BRACKET = /^[\d.,;%+−–—-]+$/u;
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
  let grounded: Set<string> | undefined;
  let previousLine: MarkdownBlockLine | undefined;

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
          `${REPORT_CHART_ID_PREFIX}${charts.length + 1}`,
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
    } else {
      if (
        previousLine &&
        previousLine.end < line.start &&
        previousLine.content.trim() !== "" &&
        line.content.trim() !== ""
      ) {
        report.push(blockSeparator(markdown, previousLine, line));
      }
      previousLine = line;
    }
  }
  finishFence(markdown.length);
  return { markdown: report.join("") + markdown.slice(copied), charts, rejected };
}

function blockSeparator(
  markdown: string,
  previous: MarkdownBlockLine,
  next: MarkdownBlockLine,
): string {
  const ending = markdown.slice(previous.end - 2, previous.end).match(/(?:\r\n|[\r\n])$/u)?.[0];
  let sharedPrefixEnd = 0;
  for (const [index, quote] of next.quotePath.entries()) {
    if (previous.quotePath[index]?.id !== quote.id) break;
    sharedPrefixEnd = quote.prefixEnd;
  }
  return next.containerPrefix.slice(0, sharedPrefixEnd).trimEnd() + (ending ?? "\n");
}

function bodyLength(markdown: string, start: number, end: number): number {
  if (end > start && markdown[end - 1] === "\n") end -= 1;
  if (end > start && markdown[end - 1] === "\r") end -= 1;
  return end - start;
}

function readChart(
  body: string,
  grounded: ReadonlySet<string>,
  id: string,
): ChartArtifact | undefined {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;
  if (!hasExactJsonNumbers(body)) return undefined;

  const input = json as Record<string, unknown>;
  if (typeof input.caption === "string") input.caption = input.caption.replace(CAPTION_TOKENS, "");
  const validated = validateChartInput(input);
  if (!validated.ok) return undefined;

  const points = validated.value.series.flatMap((series) => series.points);
  if (points.length < 2 || points.some(({ y }) => !grounded.has(storedNumberKey(y))))
    return undefined;
  const chart = { ...validated.value, id };
  return isAnswerArtifact(chart) ? chart : undefined;
}

/** Scans valid JSON strings and numbers so raw numeric tokens can be checked before use. */
function hasExactJsonNumbers(body: string): boolean {
  for (const match of body.matchAll(JSON_STRING_OR_NUMBER)) {
    const { literal, sign, integer, fraction, exponent } = match.groups!;
    if (literal === undefined) continue;
    const value = Number(literal);
    if (
      !Number.isFinite(value) ||
      Object.is(value, -0) ||
      decimalKey(integer, fraction, sign === "-", Number(exponent ?? 0)) !== storedNumberKey(value)
    ) {
      return false;
    }
  }
  return true;
}

/** Finds exact decimal readings, including both interpretations of an ambiguous comma. */
function groundingNumbers(texts: readonly string[]): Set<string> {
  const numbers = new Set<string>();
  for (const text of texts) {
    const readings = text.replace(BRACKET_TOKEN, (brackets, label: string) => {
      const token = label.trim();
      const citation =
        SHORT_CITATION.test(token) || (isCitationHandle(token) && !NUMERIC_BRACKET.test(token));
      return citation ? "\n" : brackets;
    });
    for (const match of readings.matchAll(NUMBER_IN_TEXT)) {
      const { sign, integer, separator, fraction } = match.groups!;
      const digits = separator ? integer.replaceAll(separator, "") : integer;
      const negative = sign !== undefined;
      numbers.add(decimalKey(digits, fraction, negative));
      if (separator === "," && !fraction) {
        numbers.add(decimalKey(digits.slice(0, -3), digits.slice(-3), negative));
      }
    }
  }
  return numbers;
}

function storedNumberKey(value: number): string {
  const [decimal, exponent = "0"] = String(Math.abs(value)).split("e");
  const [integer, fraction] = decimal.split(".");
  return decimalKey(integer, fraction, value < 0, Number(exponent));
}

/** Normalizes decimal digits without rounding by factoring out powers of ten. */
function decimalKey(integer: string, fraction = "", negative = false, exponent = 0): string {
  const digits = (integer + fraction).replace(/^0+/u, "");
  const sign = negative ? "-" : "";
  if (digits === "") return `${sign}0`;

  let end = digits.length;
  while (digits[end - 1] === "0") end -= 1;
  const power = exponent + digits.length - end - fraction.length;
  return `${sign}${digits.slice(0, end)}e${power}`;
}
