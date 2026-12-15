import { matchesWithStart } from "@core/text";
import { readReportBlockData } from "./reportBlocks";
import { plainProse, proseLines } from "./reportProse";
import type { ReportRemark } from "./reportReviewTypes";

const MIN_FIGURE_DIGITS = 3;
const MIN_BARE_YEAR = 1900;
const MAX_BARE_YEAR = 2100;
export const MAX_STALE_FIGURES = 8;
export const MAX_STALE_SECTIONS = 4;
const MAX_CONSISTENCY_QUOTE_CHARS = 300;

const FIGURE =
  /(\d{2}\.\d{2}\.\d{4})(?![\p{N}])|(\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)|\d+)(?:[.,](\d+))?/gu;
const FIGURE_NEIGHBOUR = /[\p{L}\p{N}_]/u;
const SENTENCE_BREAK = /[.!?]\s+/gu;

export interface StaleSection {
  section: number;
  figures: readonly string[];
  replacedIn: readonly number[];
}

export interface ProseFigure {
  value: string;
  kind: "date" | "year" | "short" | "long";
  end: number;
}

/**
 * Yields every number and date of a text in order, with digit groups joined, the decimal separator
 * unified and the index after it. A short figure holds under three digits and a year is a bare one
 * from 1900 to 2100.
 */
export function* proseFigures(prose: string): Generator<ProseFigure> {
  for (const match of matchesWithStart(prose, FIGURE, { notAfter: FIGURE_NEIGHBOUR })) {
    const [text, date, integer, decimal] = match;
    const end = match.index + text.length;
    if (date !== undefined) {
      yield { value: date, kind: "date", end };
      continue;
    }
    const whole = integer.replace(/[ \u00a0\u202f]/gu, "");
    const value = decimal === undefined ? whole : `${whole}.${decimal}`;
    const short = whole.length + (decimal?.length ?? 0) < MIN_FIGURE_DIGITS;
    const year = decimal === undefined && isBareYear(integer);
    yield { value, kind: short ? "short" : year ? "year" : "long", end };
  }
}

/**
 * Reads the numeric figures of a section's own prose, without citation tokens, links, code spans
 * and fenced blocks. A date is one token and a number has its digit groups joined and its decimal
 * separator unified; tokens under three digits and bare years from 1900 to 2100 are left out.
 */
export function figureTokens(text: string): ReadonlySet<string> {
  const figures = new Set<string>();
  addFigures(figures, text);
  return figures;
}

/** Reads the figures a section states in its prose and in its chart and block fences. */
function sectionFigures(section: string): ReadonlySet<string> {
  const figures = new Set(figureTokens(section));
  for (const { texts, numbers } of readReportBlockData(section)) {
    for (const text of [...texts, ...numbers]) addFigures(figures, text);
  }
  return figures;
}

function addFigures(figures: Set<string>, text: string): void {
  for (const { value, kind } of proseFigures(plainProse(text))) {
    if (kind === "date" || kind === "long") figures.add(value);
  }
}

/**
 * Finds the sections that no revision touched and that still hold a figure a revised section
 * removed and no revised section holds now. Lists at most 4 sections of at most 8 figures each, in
 * section order, with the revised sections each figure was removed from; numbers count from 1.
 */
export function staleFigures(
  before: readonly string[],
  after: readonly string[],
  revised: ReadonlySet<number>,
): StaleSection[] {
  const held = new Set<string>();
  for (const number of revised)
    for (const figure of sectionFigures(after[number - 1] ?? "")) held.add(figure);
  const removedFrom = new Map<string, number[]>();
  for (const number of revised) {
    for (const figure of sectionFigures(before[number - 1] ?? "")) {
      if (held.has(figure)) continue;
      removedFrom.set(figure, [...(removedFrom.get(figure) ?? []), number]);
    }
  }
  const stale: StaleSection[] = [];
  for (let index = 0; index < after.length && stale.length < MAX_STALE_SECTIONS; index++) {
    const figures = [...sectionFigures(after[index])]
      .filter((figure) => removedFrom.has(figure))
      .slice(0, MAX_STALE_FIGURES);
    if (figures.length === 0) continue;
    const replacedIn = [...new Set(figures.flatMap((figure) => removedFrom.get(figure)!))];
    stale.push({ section: index + 1, figures, replacedIn: replacedIn.sort((a, b) => a - b) });
  }
  return stale;
}

/**
 * Builds one rewrite remark per stale section that names the figures its revised sections no
 * longer state and quotes the first sentence or table row of the section that holds one.
 */
export function consistencyRemarks(
  stale: readonly StaleSection[],
  sections: readonly string[],
  createId: (prefix: string) => string,
): ReportRemark[] {
  return stale.map(({ section, figures, replacedIn }) => ({
    remarkId: createId("consistency"),
    section,
    quote: firstFigureText(sections[section - 1] ?? "", new Set(figures)),
    problem: `The section states ${figures.join(", ")}, which was removed from revised section ${replacedIn.join(", ")}.`,
    needs: "rewrite",
    title: "",
    task: "",
  }));
}

function isBareYear(integer: string): boolean {
  const year = Number(integer);
  return /^\d{4}$/u.test(integer) && year >= MIN_BARE_YEAR && year <= MAX_BARE_YEAR;
}

function sentencesOf(line: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const match of line.matchAll(SENTENCE_BREAK)) {
    sentences.push(line.slice(start, match.index + 1));
    start = match.index + match[0].length;
  }
  sentences.push(line.slice(start));
  return sentences;
}

function holdsAny(text: string, figures: ReadonlySet<string>): boolean {
  return [...figureTokens(text)].some((figure) => figures.has(figure));
}

function firstFigureText(section: string, figures: ReadonlySet<string>): string | null {
  const prose = proseLines(section);
  for (const [index, line] of section.split("\n").entries()) {
    if (!holdsAny(prose[index], figures)) continue;
    const text = line.trim().startsWith("|")
      ? line.trim()
      : (sentencesOf(line).find((sentence) => holdsAny(sentence, figures)) ?? line);
    return text.trim().slice(0, MAX_CONSISTENCY_QUOTE_CHARS);
  }
  return null;
}
