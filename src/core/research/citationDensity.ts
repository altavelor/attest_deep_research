import {
  isMarkdownCodeIndex,
  markdownCodeRanges,
  markdownTableRanges,
  type MarkdownCodeRange,
} from "./citationTokens";
import { markdownBlockLines } from "./markdownBlockLines";

export interface CitationDensityOptions {
  maxLabelsPerSentence?: number;
}

export interface CitationDensityResult {
  text: string;
  removedOccurrences: number;
  removedByLabel: Record<string, number>;
}

interface CitationOccurrence {
  start: number;
  end: number;
  label: string;
  paragraph: number;
  sentence: number;
  removed: boolean;
}

const BRACKET_TOKEN = /\[([^\]\r\n]{1,200})\]/g;
const PARAGRAPH_BREAK = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n|\r(?!\n)|\n)/g;
const SENTENCE_END = /(?:[.!?]+(?=\s|$)|[。！？]+)/g;

export function normalizeCitationDensity(
  text: string,
  citationLabels: ReadonlySet<string>,
  options: CitationDensityOptions = {},
): string {
  return normalizeCitationDensityWithDiagnostics(text, citationLabels, options).text;
}

export function normalizeCitationDensityWithDiagnostics(
  text: string,
  citationLabels: ReadonlySet<string>,
  options: CitationDensityOptions = {},
): CitationDensityResult {
  if (citationLabels.size === 0) return unchangedDensityResult(text);

  const occurrences = citationOccurrences(text, citationLabels, markdownTableRanges(text));
  if (occurrences.length < 2) return unchangedDensityResult(text);

  const remainingByLabel = occurrenceCounts(occurrences);
  collapseCitationGroups(text, occurrences, remainingByLabel);
  capSentenceLabels(
    occurrences,
    remainingByLabel,
    Math.max(1, Math.floor(options.maxLabelsPerSentence ?? 3)),
  );
  collapseAdjacentSentenceRepeats(occurrences, remainingByLabel);

  const removed = occurrences.filter((occurrence) => occurrence.removed);
  if (removed.length === 0) return unchangedDensityResult(text);
  const removedByLabel: Record<string, number> = {};
  for (const occurrence of removed) {
    removedByLabel[occurrence.label] = (removedByLabel[occurrence.label] ?? 0) + 1;
  }
  return {
    text: removeOccurrences(text, occurrences),
    removedOccurrences: removed.length,
    removedByLabel,
  };
}

function unchangedDensityResult(text: string): CitationDensityResult {
  return { text, removedOccurrences: 0, removedByLabel: {} };
}

export function replaceCitationTokens(
  text: string,
  citationLabels: ReadonlySet<string>,
  replacement: (label: string) => string,
): string {
  const occurrences = citationOccurrences(text, citationLabels);
  if (occurrences.length === 0) return text;

  let result = "";
  let copiedUpTo = 0;
  for (const occurrence of occurrences) {
    result += text.slice(copiedUpTo, occurrence.start);
    result += replacement(occurrence.label);
    copiedUpTo = occurrence.end;
  }
  return result + text.slice(copiedUpTo);
}

/** Produces the text used to locate prose paragraphs and sentences. */
function textOutsideTables(text: string, tables: readonly MarkdownCodeRange[]): string {
  const sections: string[] = [];
  let copiedUpTo = 0;
  for (const { start, end } of tables) {
    if (copiedUpTo < start) sections.push(text.slice(copiedUpTo, start));
    copiedUpTo = end;
  }
  sections.push(text.slice(copiedUpTo));
  for (let index = 1; index < sections.length; index++) {
    if (sections[index - 1].endsWith("\r") && sections[index].startsWith("\n")) {
      sections[index - 1] = sections[index - 1].slice(0, -1) + "\n";
    }
  }
  return sections.join("");
}

function citationOccurrences(
  text: string,
  citationLabels: ReadonlySet<string>,
  tables?: readonly MarkdownCodeRange[],
): CitationOccurrence[] {
  const forDensity = tables !== undefined;
  const prose = tables?.length ? textOutsideTables(text, tables) : text;
  const paragraphBreaks = [...prose.matchAll(PARAGRAPH_BREAK)];
  const codeRanges = markdownCodeRanges(text, true);
  const { protectedStarts, definitions } = protectedMarkdownBrackets(
    text,
    citationLabels,
    forDensity ? codeRanges : undefined,
  );
  const occurrences: CitationOccurrence[] = [];
  let paragraph = 0;
  let paragraphStart = 0;
  let tableIndex = 0;
  let omittedLength = 0;

  for (const match of text.matchAll(BRACKET_TOKEN)) {
    const start = match.index;
    if (start === undefined) continue;
    if (tables) {
      while (tableIndex < tables.length && tables[tableIndex].end <= start) {
        omittedLength += tables[tableIndex].end - tables[tableIndex].start;
        tableIndex++;
      }
      if (tableIndex < tables.length && tables[tableIndex].start <= start) continue;
    }
    const label = match[1].trim();
    if (
      !citationLabels.has(label) ||
      isMarkdownCodeIndex(start, codeRanges) ||
      protectedStarts.has(start) ||
      (forDensity && definitions.has(normalizeReferenceId(label))) ||
      isInlineMarkdownLink(text, start + match[0].length)
    )
      continue;

    const proseStart = start - omittedLength;
    while (
      paragraph < paragraphBreaks.length &&
      (paragraphBreaks[paragraph].index ?? 0) + paragraphBreaks[paragraph][0].length <= proseStart
    ) {
      const boundary = paragraphBreaks[paragraph];
      paragraphStart = (boundary.index ?? 0) + boundary[0].length;
      paragraph += 1;
    }

    occurrences.push({
      start,
      end: start + match[0].length,
      label,
      paragraph,
      sentence: sentenceNumber(prose.slice(paragraphStart, proseStart)),
      removed: false,
    });
  }

  return occurrences;
}

function isInlineMarkdownLink(text: string, tokenEnd: number): boolean {
  return text[tokenEnd] === "(";
}

function protectedMarkdownBrackets(
  text: string,
  citationLabels: ReadonlySet<string>,
  codeRanges?: readonly MarkdownCodeRange[],
): { protectedStarts: Set<number>; definitions: Set<string> } {
  const protectedStarts = new Set<number>();
  const definitions = new Set<string>();
  let codeIndex = 0;
  for (const { label, start } of referenceDefinitions(text, codeRanges !== undefined)) {
    if (codeRanges) {
      while (codeIndex < codeRanges.length && codeRanges[codeIndex].end <= start) codeIndex++;
      if (codeIndex < codeRanges.length && codeRanges[codeIndex].start <= start) continue;
    }
    definitions.add(normalizeReferenceId(label));
    protectedStarts.add(start);
  }

  for (const match of text.matchAll(/!?\[([^\]\r\n]*)\]\[([^\]\r\n]*)\]/g)) {
    const referenceId = normalizeReferenceId(match[2] || match[1]);
    const secondLabel = match[2].trim();
    const clearlyReference = !citationLabels.has(secondLabel) || definitions.has(referenceId);
    if (!clearlyReference) continue;
    const firstStart = (match.index ?? 0) + (match[0].startsWith("!") ? 1 : 0);
    const secondStart = text.indexOf("[", firstStart + 1);
    protectedStarts.add(firstStart);
    if (secondStart !== -1) protectedStarts.add(secondStart);
  }
  return { protectedStarts, definitions };
}

function* referenceDefinitions(
  text: string,
  requireBlockBoundary: boolean,
): IterableIterator<{ label: string; start: number }> {
  if (requireBlockBoundary) {
    for (const { reference } of markdownBlockLines(text)) {
      if (reference) yield reference;
    }
  } else {
    for (const match of text.matchAll(/^ {0,3}\[([^\]\r\n]+)\]:[ \t]*\S+/gm)) {
      yield { label: match[1], start: match.index + match[0].indexOf("[") };
    }
  }
}

function normalizeReferenceId(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function sentenceNumber(prefix: string): number {
  return [...prefix.matchAll(SENTENCE_END)].length;
}

function occurrenceCounts(occurrences: readonly CitationOccurrence[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const occurrence of occurrences) {
    counts.set(occurrence.label, (counts.get(occurrence.label) ?? 0) + 1);
  }
  return counts;
}

function collapseCitationGroups(
  text: string,
  occurrences: CitationOccurrence[],
  remainingByLabel: Map<string, number>,
): void {
  let previous: CitationOccurrence | undefined;
  for (const occurrence of occurrences) {
    if (
      previous &&
      previous.label === occurrence.label &&
      previous.paragraph === occurrence.paragraph &&
      previous.sentence === occurrence.sentence &&
      /^[ \t]*$/.test(text.slice(previous.end, occurrence.start))
    ) {
      removeIfAnotherRemains(occurrence, remainingByLabel);
    }
    previous = occurrence;
  }
}

function collapseAdjacentSentenceRepeats(
  occurrences: CitationOccurrence[],
  remainingByLabel: Map<string, number>,
): void {
  const lastSentenceByLabel = new Map<string, { paragraph: number; sentence: number }>();
  for (const occurrence of occurrences) {
    if (occurrence.removed) continue;
    const previous = lastSentenceByLabel.get(occurrence.label);
    if (
      previous &&
      previous.paragraph === occurrence.paragraph &&
      previous.sentence + 1 === occurrence.sentence
    ) {
      removeIfAnotherRemains(occurrence, remainingByLabel);
      lastSentenceByLabel.set(occurrence.label, {
        paragraph: occurrence.paragraph,
        sentence: occurrence.sentence,
      });
      continue;
    }
    lastSentenceByLabel.set(occurrence.label, {
      paragraph: occurrence.paragraph,
      sentence: occurrence.sentence,
    });
  }
}

function capSentenceLabels(
  occurrences: CitationOccurrence[],
  remainingByLabel: Map<string, number>,
  maximum: number,
): void {
  const bySentence = new Map<string, CitationOccurrence[]>();
  for (const occurrence of occurrences) {
    if (occurrence.removed) continue;
    const key = `${occurrence.paragraph}:${occurrence.sentence}`;
    const sentenceOccurrences = bySentence.get(key) ?? [];
    sentenceOccurrences.push(occurrence);
    bySentence.set(key, sentenceOccurrences);
  }

  for (const sentenceOccurrences of bySentence.values()) {
    for (const occurrence of sentenceOccurrences.slice(maximum)) {
      removeIfAnotherRemains(occurrence, remainingByLabel);
    }
  }
}

function removeIfAnotherRemains(
  occurrence: CitationOccurrence,
  remainingByLabel: Map<string, number>,
): void {
  const remaining = remainingByLabel.get(occurrence.label) ?? 0;
  if (remaining <= 1) return;
  occurrence.removed = true;
  remainingByLabel.set(occurrence.label, remaining - 1);
}

function removeOccurrences(text: string, occurrences: readonly CitationOccurrence[]): string {
  let result = "";
  let copiedUpTo = 0;
  for (const occurrence of occurrences) {
    result += text.slice(copiedUpTo, occurrence.start);
    if (!occurrence.removed) {
      result += text.slice(occurrence.start, occurrence.end);
    } else if (/^[.,!?;:。！？]/u.test(text.slice(occurrence.end))) {
      result = result.replace(/[ \t]+$/u, "");
    }
    copiedUpTo = occurrence.end;
  }
  return result + text.slice(copiedUpTo);
}
