import type { DerivedFigure } from "@core/media";
import { isCitationHandle } from "../citationTokens";

const NUMBER_IN_TEXT =
  /(?<sign>(?<![\p{L}\p{Nd}])[-−])?(?<integer>\d{1,3}(?<separator>[ ,\u00a0\u202f])\d{3}(?!\d)(?:\k<separator>\d{3}(?!\d))*|\d+)(?:[.,](?<fraction>\d+))?/gu;
const JSON_STRING_OR_NUMBER =
  /"(?:\\.|[^"\\])*"|(?<literal>(?<sign>-?)(?<integer>0|[1-9]\d*)(?:\.(?<fraction>\d+))?(?:[eE](?<exponent>[+-]?\d+))?)/gu;
const DOTTED_DATE = /(?<![\p{Nd}.,])(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\p{Nd})/gu;
const SPACED_BRACKET_TOKEN = /(?<! ) *\[(?<label>[^\[\]\r\n]+)\]/gu;
const SHORT_CITATION = /^s\d+(?:r\d+)?(?:[ ,]+s\d+(?:r\d+)?)*$/iu;
const NUMERIC_BRACKET = /^[\d.,;%+−–—-]+$/u;

export interface Grounding {
  number(value: number): boolean;
  figure(figure: number | DerivedFigure): boolean;
  text(text: string): boolean;
}

/**
 * Tells whether figures occur in the material a report was written from. A derived figure needs
 * every input there except a scale factor, and a text needs every number it holds, an ambiguous
 * comma read as a group separator.
 */
export function groundingOf(texts: readonly string[]): Grounding {
  let numbers: Set<string> | undefined;
  const known = () => (numbers ??= numbersOf(texts));
  const number = (value: number) => known().has(storedNumberKey(value));
  return {
    number,
    figure: (figure) =>
      typeof figure === "number"
        ? number(figure)
        : figure.inputs.every(
            (input, index) => (figure.op === "scale" && index === 1) || number(input),
          ),
    text: (text) =>
      Array.from(text.matchAll(NUMBER_IN_TEXT)).every((match) =>
        known().has(readingsOf(match)[0]!),
      ),
  };
}

/** Replaces bracketed citation tokens and the spaces before them, collecting their labels. */
export function withoutCitationTokens(text: string, replacement: string, cited?: string[]): string {
  return text.replace(SPACED_BRACKET_TOKEN, (brackets, label: string) => {
    const token = label.trim();
    const citation =
      SHORT_CITATION.test(token) || (isCitationHandle(token) && !NUMERIC_BRACKET.test(token));
    if (!citation) return brackets;
    cited?.push(token);
    return replacement;
  });
}

/** Scans valid JSON strings and numbers so raw numeric tokens can be checked before use. */
export function hasExactJsonNumbers(body: string): boolean {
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

/** Finds the exact decimal readings of every number and date part outside citation tokens. */
function numbersOf(texts: readonly string[]): Set<string> {
  const numbers = new Set<string>();
  for (const text of texts) {
    const material = withoutCitationTokens(text, "\n");
    for (const match of material.matchAll(NUMBER_IN_TEXT)) {
      for (const reading of readingsOf(match)) numbers.add(reading);
    }
    for (const [, ...parts] of material.matchAll(DOTTED_DATE)) {
      for (const part of parts) numbers.add(decimalKey(part));
    }
  }
  return numbers;
}

/** Reads a number as written, including both interpretations of an ambiguous comma. */
function readingsOf(match: RegExpMatchArray): string[] {
  const { sign, integer, separator, fraction } = match.groups!;
  const digits = separator ? integer.replaceAll(separator, "") : integer;
  const negative = sign !== undefined;
  const readings = [decimalKey(digits, fraction, negative)];
  if (separator === "," && !fraction) {
    readings.push(decimalKey(digits.slice(0, -3), digits.slice(-3), negative));
  }
  return readings;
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
