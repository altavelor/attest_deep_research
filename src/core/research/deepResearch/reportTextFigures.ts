const FIGURE_IN_TEXT =
  /(?<sign>(?<![\p{L}\p{Nd}])[-−])?(?<![\p{Nd}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}])(?:(?<head>[1-9]\d{0,2})(?<group>[,.'’    ])\d{3}(?!\d)(?:\k<group>\d{3}(?!\d))*(?:(?!\k<group>)[.,](?<tail>\d+))?|(?<integer>\d+)(?:[.,](?<fraction>\d+))?)/gu;
const DOTTED_DATE = /(?<![\p{Nd}.,])(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\p{Nd})/gu;
const POWER_OF_TEN = /^10*$/u;
const ISO_DATE = /(?<!\p{Nd})(\d{4})-(\d{2})(?:-(\d{2}))?(?!\p{Nd})/gu;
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
const DAY = "(?<!\\p{Nd})(\\d{1,2})(?:st|nd|rd|th|-?го)?";
const YEAR = "(?:,?\\s+(\\d{4})(?!\\p{Nd}))";
const NAMED_DATES = MONTH_NAMES.map((names) => {
  const month = `(?<!\\p{L})(?:${names})(?!\\p{L})\\.?`;
  return {
    dayFirst: new RegExp(`${DAY}\\s+${month}${YEAR}?`, "giu"),
    monthFirst: new RegExp(`${month}\\s+${DAY}(?!\\p{Nd})${YEAR}?`, "giu"),
    monthOnly: new RegExp(`${month}${YEAR}`, "giu"),
    bare: names.endsWith("may") ? undefined : new RegExp(month, "iu"),
  };
});

/** Returns the day, month and year of every dotted date, as written. */
export function dateParts(text: string): string[] {
  return Array.from(text.matchAll(DOTTED_DATE)).flatMap(([, ...parts]) => parts);
}

/**
 * Lists the months and days the texts state, as `YYYY-MM` and `YYYY-MM-DD`, with `-` for a year
 * the date was written without. Dates are read from numbers and Russian or English month names.
 */
export function statedDates(texts: readonly string[]): Set<string> {
  const dates = new Set<string>();
  const add = (year: string | undefined, month: number, day?: string) => {
    const monthKey = `${year ?? "-"}-${String(month).padStart(2, "0")}`;
    dates.add(monthKey);
    if (day !== undefined) dates.add(`${monthKey}-${day.padStart(2, "0")}`);
  };
  for (const text of texts) {
    const normalized = text.normalize("NFKC");
    for (const [, year, month, day] of normalized.matchAll(ISO_DATE)) add(year, Number(month), day);
    for (const [, day, month, year] of normalized.matchAll(DOTTED_DATE)) {
      add(year, Number(month), day);
    }
    NAMED_DATES.forEach(({ dayFirst, monthFirst, monthOnly, bare }, index) => {
      const month = index + 1;
      const rest = normalized
        .replace(dayFirst, (_, day: string, year?: string) => (add(year, month, day), " "))
        .replace(monthFirst, (_, day: string, year?: string) => (add(year, month, day), " "))
        .replace(monthOnly, (_, year: string) => (add(year, month), " "));
      if (bare?.test(rest)) add(undefined, month);
    });
  }
  return dates;
}

/** Lists the figures a text holds under every reading of their separators, date parts included. */
export function textFigures(texts: readonly string[]): Set<string> {
  const figures = new Set<string>();
  for (const text of texts) {
    const normalized = text.normalize("NFKC");
    for (const match of normalized.matchAll(FIGURE_IN_TEXT)) {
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
  return Array.from(claim.normalize("NFKC").matchAll(FIGURE_IN_TEXT)).every((match) => {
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
  if (head === undefined) return [written(sign, integer!, fraction)];
  const body = match[0].slice(sign.length, tail === undefined ? undefined : -tail.length - 1);
  const parts = body.split(group!);
  const grouped = written(sign, parts.join(""), tail);
  const mayBeFraction =
    parts.length === 2 && tail === undefined && (group === "," || group === ".");
  return mayBeFraction ? [grouped, written(sign, head, parts[1])] : [grouped];
}

function written(sign: string, integer: string, fraction?: string): string {
  const whole = integer.replace(/^0+(?=\d)/u, "");
  return `${sign ? "-" : ""}${whole}${fraction === undefined ? "" : `.${fraction}`}`;
}
