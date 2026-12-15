import { characterBefore, matchesWithStart } from "@core/text";

const FIGURE_IN_TEXT =
  /(?<sign>[-−])?(?:(?<head>[1-9]\d{0,2})(?<group>[,.'’ \u{a0}\u{2009}\u{202f}])\d{3}(?!\d)(?:\k<group>\d{3}(?!\d))*(?:(?!\k<group>)[.,](?<tail>\d+))?|(?<integer>\d+)(?:[.,](?<fraction>\d+))?)/gu;
const DOTTED_DATE = /(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\p{Nd})/gu;
const DIGIT_NEIGHBOUR = /\p{Nd}/u;
const DATE_SEPARATOR_NEIGHBOUR = /[\p{Nd}.,]/u;
const LETTER_NEIGHBOUR = /\p{L}/u;
const SIGN_NEIGHBOUR = /[\p{L}\p{Nd}]/u;
const NUMBER_NEIGHBOUR = /[\p{Nd}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u;
const POWER_OF_TEN = /^10*$/u;
const ISO_DATE = /(\d{4})-(\d{2})(?:-(\d{2}))?(?!\p{Nd})/gu;
const MONTH_NAMES = [
  "январ[ьяе]|jan(?:uary)?",
  "феврал[ьяе]|feb(?:ruary)?",
  "март[ае]?|mar(?:ch)?",
  "апрел[ьяе]|apr(?:il)?",
  "ма[йяе]|may",
  "июн[ьяе]|june?",
  "июл[ьяе]|july?",
  "август[ае]?|aug(?:ust)?",
  "сентябр[ьяе]|sep(?:t(?:ember)?)?",
  "октябр[ьяе]|oct(?:ober)?",
  "ноябр[ьяе]|nov(?:ember)?",
  "декабр[ьяе]|dec(?:ember)?",
];
const DAY = "(\\d{1,2})(?:st|nd|rd|th|-?го)?";
const YEAR = "(?:,?\\s+(\\d{4})(?!\\p{Nd}))";
const NAMED_DATES = MONTH_NAMES.map((names) => {
  const month = `(?:${names})(?!\\p{L})\\.?`;
  return {
    dayFirst: new RegExp(`${DAY}\\s+${month}${YEAR}?`, "giu"),
    monthFirst: new RegExp(`${month}\\s+${DAY}(?!\\p{Nd})${YEAR}?`, "giu"),
    monthOnly: new RegExp(`${month}${YEAR}`, "giu"),
  };
});

/** Returns the day, month and year of every dotted date, as written. */
export function dateParts(text: string): string[] {
  return Array.from(startingAfterOther(text, DOTTED_DATE, DATE_SEPARATOR_NEIGHBOUR)).flatMap(
    ([, ...parts]) => parts,
  );
}

function startingAfterOther(
  text: string,
  pattern: RegExp,
  neighbour: RegExp,
): Generator<RegExpExecArray> {
  return matchesWithStart(text, pattern, { notAfter: neighbour });
}

function figureMatches(text: string): RegExpExecArray[] {
  return Array.from(
    matchesWithStart(text, FIGURE_IN_TEXT, {
      notAfter: DIGIT_NEIGHBOUR,
      accepts: (match) => {
        const before = characterBefore(text, match.index);
        return !(match.groups?.sign === undefined ? NUMBER_NEIGHBOUR : SIGN_NEIGHBOUR).test(before);
      },
    }),
  );
}

/**
 * Lists the months and days the texts state together with a year, as `YYYY-MM` and `YYYY-MM-DD`.
 * A date written without its year counts for nothing, as the year of another event must not be
 * joined to it. Dates are read from numbers and Russian or English month names.
 */
export function statedDates(texts: readonly string[]): Set<string> {
  const dates = new Set<string>();
  const add = (year: string | undefined, month: number, day?: string) => {
    if (year === undefined) return;
    const monthKey = `${year}-${String(month).padStart(2, "0")}`;
    dates.add(monthKey);
    if (day !== undefined) dates.add(`${monthKey}-${day.padStart(2, "0")}`);
  };
  for (const text of texts) {
    const normalized = text.normalize("NFKC");
    for (const [, year, month, day] of startingAfterOther(normalized, ISO_DATE, DIGIT_NEIGHBOUR)) {
      add(year, Number(month), day);
    }
    for (const [, day, month, year] of startingAfterOther(
      normalized,
      DOTTED_DATE,
      DATE_SEPARATOR_NEIGHBOUR,
    )) {
      add(year, Number(month), day);
    }
    NAMED_DATES.forEach(({ dayFirst, monthFirst, monthOnly }, index) => {
      const month = index + 1;
      for (const [, day, year] of startingAfterOther(normalized, dayFirst, DIGIT_NEIGHBOUR)) {
        add(year, month, day);
      }
      for (const [, day, year] of startingAfterOther(normalized, monthFirst, LETTER_NEIGHBOUR)) {
        add(year, month, day);
      }
      for (const [, year] of startingAfterOther(normalized, monthOnly, LETTER_NEIGHBOUR)) {
        add(year, month);
      }
    });
  }
  return dates;
}

/** Lists the figures a text holds under every reading of their separators, date parts included. */
export function textFigures(texts: readonly string[]): Set<string> {
  const figures = new Set<string>();
  for (const text of texts) {
    const normalized = text.normalize("NFKC");
    for (const match of figureMatches(normalized)) {
      for (const reading of readingsOf(match)) figures.add(reading);
    }
    for (const part of dateParts(normalized)) figures.add(written("", part));
  }
  return figures;
}

/**
 * Tells whether every figure of a claim has a reading among the held ones, written fraction digits
 * included. Digits attached to a preceding letter of an alphabet are part of a name, and in a
 * column label a power of ten names a unit.
 */
export function statesOnly(claim: string, held: ReadonlySet<string>, isLabel = false): boolean {
  return figureMatches(claim.normalize("NFKC")).every((match) => {
    const readings = readingsOf(match);
    return (
      (isLabel && readings.some((reading) => POWER_OF_TEN.test(reading))) ||
      readings.some((reading) => held.has(reading))
    );
  });
}

/**
 * Reads a figure as its separators allow: three digits after a separator may be a group, and after
 * a single comma or point they may also be the fraction.
 */
function readingsOf(match: RegExpMatchArray): string[] {
  const { sign = "", head, group, tail, integer, fraction } = match.groups!;
  if (head === undefined) return [written(sign, integer, fraction)];
  const body = match[0].slice(sign.length, tail === undefined ? undefined : -tail.length - 1);
  const parts = body.split(group);
  const grouped = written(sign, parts.join(""), tail);
  const mayBeFraction =
    parts.length === 2 && tail === undefined && (group === "," || group === ".");
  return mayBeFraction ? [grouped, written(sign, head, parts[1])] : [grouped];
}

function written(sign: string, integer: string, fraction?: string): string {
  const whole = integer.replace(/^0+(?=\d)/u, "");
  return `${sign ? "-" : ""}${whole}${fraction === undefined ? "" : `.${fraction}`}`;
}
