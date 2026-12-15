import type { DerivedFigure } from "@core/media";
import { characterBefore, matchesWithStart } from "@core/text";
import { isCitationHandle } from "../citationTokens";
import { dateParts, statedDates, statesOnly, textFigures } from "./reportTextFigures";

const NUMBER_IN_TEXT =
  /(?<sign>[-−])?(?<integer>\d{1,3}(?<separator>[ ,\u00a0\u202f])\d{3}(?!\d)(?:\k<separator>\d{3}(?!\d))*|\d+)(?:[.,](?<fraction>\d+))?/gu;
const JSON_STRING_OR_NUMBER =
  /"(?:\\.|[^"\\])*"|(?<literal>(?<sign>-?)(?<integer>0|[1-9]\d*)(?:\.(?<fraction>\d+))?(?:[eE](?<exponent>[+-]?\d+))?)/gu;
const BRACKET_TOKEN = /\[(?<label>[^\[\]\r\n]+)\]/gu;
const SIGN_NEIGHBOUR = /[\p{L}\p{Nd}]/u;
const SHORT_CITATION = /^s\d+(?:r\d+)?(?:[ ,]+s\d+(?:r\d+)?)*$/iu;
const NUMERIC_BRACKET = /^[\d.,;%+−–—-]+$/u;

export interface Grounding {
  number(value: number): boolean;
  figure(figure: number | DerivedFigure): boolean;
  text(text: string): boolean;
  label(text: string): boolean;
  date(at: string): string;
}

/**
 * Tells whether figures occur in the material a report was written from. A derived figure needs
 * every input there except a scale factor, and a text or a column label every figure it states.
 */
export function groundingOf(texts: readonly string[]): Grounding {
  let numbers: Set<string> | undefined;
  let figures: Set<string> | undefined;
  let dates: Set<string> | undefined;
  const material = () => texts.map((text) => withoutCitationTokens(text, "\n"));
  const known = () => (numbers ??= numbersOf(material()));
  const stated = () => (figures ??= textFigures(material()));
  const number = (value: number) => known().has(storedNumberKey(value));
  return {
    number,
    figure: (figure) =>
      typeof figure === "number"
        ? number(figure)
        : figure.inputs.every(
            (input, index) => (figure.op === "scale" && index === 1) || number(input),
          ),
    text: (text) => statesOnly(text, stated()),
    label: (text) => statesOnly(text, stated(), true),
    date: (at) => {
      const held = (dates ??= statedDates(material()));
      let written = at;
      while (written.length > 4 && !held.has(written)) {
        written = written.slice(0, -3);
      }
      return written;
    },
  };
}

export const UNCHECKED_FIGURES: Grounding = {
  number: () => true,
  figure: () => true,
  text: () => true,
  label: () => true,
  date: (at) => at,
};

/** Replaces bracketed citation tokens and the spaces before them, collecting their labels. */
export function withoutCitationTokens(text: string, replacement: string, cited?: string[]): string {
  let result = "";
  let copiedUpTo = 0;
  for (const match of text.matchAll(BRACKET_TOKEN)) {
    const token = match.groups!.label.trim();
    const citation =
      SHORT_CITATION.test(token) || (isCitationHandle(token) && !NUMERIC_BRACKET.test(token));
    if (!citation) continue;
    let start = match.index;
    while (start > copiedUpTo && text[start - 1] === " ") start -= 1;
    result += text.slice(copiedUpTo, start) + replacement;
    copiedUpTo = match.index + match[0].length;
    cited?.push(token);
  }
  return result + text.slice(copiedUpTo);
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

/** Tells whether a minus sign of a match does not touch a letter or a digit before it. */
function signHasBoundary(text: string, match: RegExpExecArray): boolean {
  return (
    match.groups?.sign === undefined || !SIGN_NEIGHBOUR.test(characterBefore(text, match.index))
  );
}

/** Finds the exact decimal readings of every number and date part. */
function numbersOf(texts: readonly string[]): Set<string> {
  const numbers = new Set<string>();
  for (const text of texts) {
    for (const match of matchesWithStart(text, NUMBER_IN_TEXT, {
      accepts: (found) => signHasBoundary(text, found),
    })) {
      for (const reading of readingsOf(match)) numbers.add(reading);
    }
    for (const part of dateParts(text)) numbers.add(decimalKey(part));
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
