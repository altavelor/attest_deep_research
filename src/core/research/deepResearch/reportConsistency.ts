import { MARKDOWN_CITATION_TOKEN_SOURCE, markdownCodeRanges } from "../citationTokens";
import type { ReportRemark } from "./reportReviewTypes";

const MIN_FIGURE_DIGITS = 3;
const MIN_BARE_YEAR = 1900;
const MAX_BARE_YEAR = 2100;
export const MAX_STALE_FIGURES = 8;
export const MAX_STALE_SECTIONS = 4;
const MAX_CONSISTENCY_QUOTE_CHARS = 300;

const LINK = /!?\[[^\]\n]*\]\([^)\n]*\)/gu;
const BARE_URL = /https?:\/\/\S+/gu;
const CITATION_TOKEN = new RegExp(MARKDOWN_CITATION_TOKEN_SOURCE, "gu");
const FIGURE =
  /(?<![\p{L}\p{N}_])(\d{2}\.\d{2}\.\d{4})(?![\p{N}])|(?<![\p{L}\p{N}_])(\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)|\d+)(?:[.,](\d+))?/gu;
const SENTENCE_BREAK = /(?<=[.!?])\s+/u;

export interface StaleSection {
  section: number;
  figures: readonly string[];
  replacedIn: readonly number[];
}

/**
 * Reads the numeric figures of a section's own prose, without citation tokens, links, code spans
 * and fenced blocks. A date is one token and a number has its digit groups joined and its decimal
 * separator unified; tokens under three digits and bare years from 1900 to 2100 are left out.
 */
export function figureTokens(text: string): ReadonlySet<string> {
  const figures = new Set<string>();
  for (const match of plainProse(text).matchAll(FIGURE)) {
    const [, date, integer, decimal] = match;
    if (date !== undefined) {
      figures.add(date);
      continue;
    }
    const whole = integer!.replace(/[ \u00a0\u202f]/gu, "");
    const digits = whole.length + (decimal?.length ?? 0);
    if (digits < MIN_FIGURE_DIGITS || (decimal === undefined && isBareYear(integer!))) continue;
    figures.add(decimal === undefined ? whole : `${whole}.${decimal}`);
  }
  return figures;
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
    for (const figure of figureTokens(after[number - 1] ?? "")) held.add(figure);
  const removedFrom = new Map<string, number[]>();
  for (const number of [...revised].sort((left, right) => left - right)) {
    const now = figureTokens(after[number - 1] ?? "");
    for (const figure of figureTokens(before[number - 1] ?? "")) {
      if (now.has(figure) || held.has(figure)) continue;
      removedFrom.set(figure, [...(removedFrom.get(figure) ?? []), number]);
    }
  }
  const stale: StaleSection[] = [];
  for (let index = 0; index < after.length && stale.length < MAX_STALE_SECTIONS; index++) {
    if (revised.has(index + 1)) continue;
    const figures = [...figureTokens(after[index]!)]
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

function plainProse(text: string): string {
  let blanked = text;
  for (const { start, end } of [...markdownCodeRanges(text)].reverse()) {
    blanked = `${blanked.slice(0, start)} ${blanked.slice(end)}`;
  }
  return blanked.replace(LINK, " ").replace(CITATION_TOKEN, " ").replace(BARE_URL, " ");
}

function holdsAny(text: string, figures: ReadonlySet<string>): boolean {
  return [...figureTokens(text)].some((figure) => figures.has(figure));
}

function firstFigureText(section: string, figures: ReadonlySet<string>): string | null {
  const code = markdownCodeRanges(section);
  let offset = 0;
  for (const line of section.split("\n")) {
    const start = offset;
    offset += line.length + 1;
    if (code.some((range) => start >= range.start && start < range.end)) continue;
    if (!holdsAny(line, figures)) continue;
    const text = line.trim().startsWith("|")
      ? line.trim()
      : (line.split(SENTENCE_BREAK).find((sentence) => holdsAny(sentence, figures)) ?? line);
    return text.trim().slice(0, MAX_CONSISTENCY_QUOTE_CHARS);
  }
  return null;
}
