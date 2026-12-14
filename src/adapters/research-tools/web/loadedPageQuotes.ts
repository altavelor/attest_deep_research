import { findLastFragment } from "@adapters/chat-web";
import type { ChatWebPageFragment } from "@core/chat/chatWebPage";
import { MAX_EXTRACT_CHARS, selectVerbatimPassages } from "@core/web";
import { citePagePassages, type PageSearchDeps } from "./recordPagePassages";
import type { QuestionReading, ReadingFailure } from "./PageQuestionReader";

export interface LoadedExtract {
  chunkId: string;
  evidenceId: string;
  text: string;
}

export interface LoadedPageReading {
  reading: "extracts" | "empty" | "unavailable" | "partial";
  readChars?: number;
  extracts?: LoadedExtract[];
  omittedExtracts?: number;
}

export interface PageReadingDiagnostic {
  resultId: string;
  partsRead: number;
  readChars: number;
  returnedQuotes: number;
  keptQuotes: number;
  failure?: ReadingFailure;
}

export interface ReadPage {
  resultId: string;
  evidenceId: string;
  text: string;
  fragments: readonly ChatWebPageFragment[];
  reading: QuestionReading;
}

export interface QuoteCall {
  callId: string;
  query: string;
  signal: AbortSignal;
  maxExtracts: number;
  roomChars: number;
}

interface Quote {
  offset: number;
  text: string;
  evidenceId: string;
  chunkId: string;
}

function verbatimQuotes(
  { evidenceId, text, fragments, reading }: ReadPage,
  maxExtracts: number,
): Quote[] {
  return selectVerbatimPassages(text.slice(0, reading.readChars), reading.candidates, {
    maxExtracts,
    maxChars: MAX_EXTRACT_CHARS,
  }).map((quote) => ({
    ...quote,
    evidenceId,
    chunkId: (findLastFragment(fragments, ({ start }) => start <= quote.offset) ?? fragments[0]!)
      .id,
  }));
}

/** Admits the first quote of every page, then the second, while the result has room for them. */
function fittingQuotes(pages: readonly Quote[][], roomChars: number): Set<Quote> {
  const admitted = new Set<Quote>();
  let used = 0;
  const most = Math.max(0, ...pages.map((quotes) => quotes.length));
  for (let rank = 0; rank < most; rank += 1) {
    for (const quote of pages.flatMap((quotes) => quotes[rank] ?? [])) {
      const { chunkId, evidenceId, text } = quote;
      const cost = JSON.stringify({ chunkId, evidenceId, text }).length + 1;
      if (used + cost > roomChars) continue;
      admitted.add(quote);
      used += cost;
    }
  }
  return admitted;
}

function readingStatus({ text, reading }: ReadPage, quotes: number): LoadedPageReading["reading"] {
  if (reading.partsRead === 0 && reading.failure) return "unavailable";
  if (reading.readChars < text.length) return "partial";
  return quotes > 0 ? "extracts" : "empty";
}

/**
 * Turns what the reader proposed for each loaded page into citable quotes: those verbatim in the
 * text it read, as far as the result has room, each made evidence before it is returned.
 */
export async function citedQuotes(
  deps: PageSearchDeps,
  pages: readonly ReadPage[],
  { maxExtracts, roomChars, ...call }: QuoteCall,
): Promise<{ readings: LoadedPageReading[]; diagnostics: PageReadingDiagnostic[] }> {
  const quotes = pages.map((page) => verbatimQuotes(page, maxExtracts));
  const admitted = fittingQuotes(quotes, roomChars);
  const asked = quotes.flat().filter((quote) => admitted.has(quote));
  const outcomes = await citePagePassages(deps, asked, call);
  const cited = new Map<Quote, LoadedExtract>();
  asked.forEach((quote, index) => {
    const outcome = outcomes[index]!;
    if ("refused" in outcome) return;
    const { evidenceId, text } = outcome;
    cited.set(quote, { chunkId: quote.chunkId, evidenceId, text });
  });

  const results = pages.map((page, index) => {
    const extracts = quotes[index]!.flatMap((quote) => cited.get(quote) ?? []);
    const omitted = quotes[index]!.filter((quote) => !admitted.has(quote)).length;
    const { partsRead, readChars, candidates, failure } = page.reading;
    const status = readingStatus(page, extracts.length + omitted);
    return {
      reading: {
        reading: status,
        ...(status === "partial" ? { readChars } : {}),
        ...(extracts.length > 0 ? { extracts } : {}),
        ...(omitted > 0 ? { omittedExtracts: omitted } : {}),
      },
      diagnostic: {
        resultId: page.resultId,
        partsRead,
        readChars,
        returnedQuotes: candidates.length,
        keptQuotes: extracts.length,
        ...(failure ? { failure } : {}),
      },
    };
  });
  return {
    readings: results.map((result) => result.reading),
    diagnostics: results.map((result) => result.diagnostic),
  };
}
