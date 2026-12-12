import {
  artifactMarker,
  artifactMarkerId,
  isAnswerArtifact,
  REPORT_CHART_ID_PREFIX,
  validateChartInput,
  type ChartArtifact,
} from "@core/media";
import { isCitationHandle } from "../citationTokens";
import { markdownBlockLines } from "../markdownBlockLines";
import { stripReportFences } from "./reportFences";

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
const MARKER_CANDIDATE = /^[%[]/u;

/**
 * Removes the writer's chart fences and admits only bounded charts with grounded values. An
 * accepted top-level fence leaves a marker line where it stood; marker lines the writer typed
 * itself are removed first.
 */
export function extractReportCharts(
  markdown: string,
  groundingTexts: readonly string[],
): { markdown: string; charts: ChartArtifact[]; rejected: number } {
  const charts: ChartArtifact[] = [];
  let rejected = 0;
  let grounded: Set<string> | undefined;
  const stripped = stripReportFences(
    removeForgedMarkers(markdown),
    new Map([
      [
        REPORT_CHART_FENCE,
        {
          maxBodyChars: MAX_REPORT_CHART_CHARS,
          read(body) {
            const chart =
              body !== undefined && charts.length + rejected < MAX_REPORT_CHARTS
                ? readChart(
                    body,
                    (grounded ??= groundingNumbers(groundingTexts)),
                    `${REPORT_CHART_ID_PREFIX}${charts.length + 1}`,
                  )
                : undefined;
            if (!chart) {
              rejected += 1;
              return;
            }
            charts.push(chart);
            return `\n${artifactMarker(chart.id)}\n\n`;
          },
        },
      ],
    ]),
  );
  return { markdown: stripped, charts, rejected };
}

/** Drops top-level lines outside code that would read as a marker once citation tokens are gone. */
function removeForgedMarkers(markdown: string): string {
  let kept = "";
  let copied = 0;
  for (const line of markdownBlockLines(markdown)) {
    if (line.container !== 0 || line.kind === "fenced") continue;
    if (!MARKER_CANDIDATE.test(line.content)) continue;
    if (artifactMarkerId(withoutBracketGroups(line.content)) === undefined) continue;
    kept += markdown.slice(copied, line.start);
    copied = line.end;
  }
  return kept + markdown.slice(copied);
}

/**
 * Deletes bracket groups at any depth and the link destination right after each, in one pass. An
 * unclosed group runs to the end of the text.
 */
function withoutBracketGroups(text: string): string {
  let kept = "";
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "[") depth += 1;
    else if (depth === 0) kept += character;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) index = destinationEnd(text, index + 1) - 1;
    }
  }
  return kept;
}

/** Finds the end of a parenthesised link destination; the scan stops at a space or a bracket. */
function destinationEnd(text: string, start: number): number {
  if (text[start] !== "(") return start;
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\") index += 1;
    else if (/[\s[\]]/u.test(character)) return start;
    else if (character === "(") depth += 1;
    else if (character === ")" && --depth === 0) return index + 1;
  }
  return start;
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
  for (const field of ["subtitle", "caption"]) {
    const text = input[field];
    if (typeof text === "string") input[field] = text.replace(CAPTION_TOKENS, "");
  }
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
