import { replaceWithStart } from "@core/text";
import { proseFigures } from "./reportConsistency";
import { plainProse } from "./reportProse";

const MIN_HOLDING_SECTIONS = 3;
const MAX_REPEATED_FIGURES = 5;
const CALENDAR_DATE = /\d{1,2}\.\d{1,2}\.\d{4}(?!\p{N})/gu;
const DATE_NEIGHBOUR = /[\p{L}\p{N}_]/u;
const PERCENT_SIGN = /[ \u00a0\u202f]?%/y;

/**
 * Lists, per section numbered from 1, at most five of its figures that two or more other sections
 * state too. A figure is a percentage or a number of three or more digits; dates and bare years
 * are not figures, and a section without repeated ones is left out.
 */
export function repeatedFigures(
  sections: readonly string[],
): { section: number; figures: string[] }[] {
  const stated = sections.map(statedFigures);
  const holders = new Map<string, number>();
  for (const figures of stated) {
    for (const figure of figures) holders.set(figure, (holders.get(figure) ?? 0) + 1);
  }
  return stated.flatMap((figures, index) => {
    const repeated = [...figures]
      .filter((figure) => holders.get(figure)! >= MIN_HOLDING_SECTIONS)
      .slice(0, MAX_REPEATED_FIGURES);
    return repeated.length > 0 ? [{ section: index + 1, figures: repeated }] : [];
  });
}

function statedFigures(section: string): ReadonlySet<string> {
  const prose = replaceWithStart(
    plainProse(section),
    CALENDAR_DATE,
    { notAfter: DATE_NEIGHBOUR },
    () => " ",
  );
  const figures = new Set<string>();
  for (const { value, kind, end } of proseFigures(prose)) {
    PERCENT_SIGN.lastIndex = end;
    if (PERCENT_SIGN.test(prose)) figures.add(`${value}%`);
    else if (kind === "long") figures.add(value);
  }
  return figures;
}
