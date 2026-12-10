import { MAX_WEB_QUERY_CHARS, validWebHosts, type WebQuery } from "@core/web";
import { cleanWebQuery, fitWebQuery, isSingleWord, quoted, quoteOperatorWord } from "./queryTerms";
import type { CompiledWebQuery } from "./types";

interface BooleanSyntax {
  word(word: string): string;
  phrase(text: string): string;
  conjunction: string;
  exclusion(operand: string): string;
}

const OPENALEX_SYNTAX: BooleanSyntax = {
  word: (word) => word,
  phrase: quoted,
  conjunction: " ",
  exclusion: (operand) => `NOT (${operand})`,
};

const EUROPE_PMC_SYNTAX: BooleanSyntax = { ...OPENALEX_SYNTAX, word: quoteOperatorWord };

const ARXIV_STOP_WORDS = new Set(
  (
    "a an and are as at be but by for if in into is it no not of on or such that the their then " +
    "there these they this to was will with"
  ).split(" "),
);

const ARXIV_SYNTAX: BooleanSyntax = {
  word: (word) => `all:${ARXIV_STOP_WORDS.has(word.toLowerCase()) ? quoted(word) : word}`,
  phrase: (text) => `all:${quoted(text)}`,
  conjunction: " AND ",
  exclusion: (operand) => `ANDNOT ${operand}`,
};

const NEWSAPI_SYNTAX: BooleanSyntax = {
  word: quoteOperatorWord,
  phrase: quoted,
  conjunction: " AND ",
  exclusion: (operand) => `NOT ${operand}`,
};

export function compileOpenAlexQuery(query: WebQuery): CompiledWebQuery {
  return { query: compileBoolean(query, OPENALEX_SYNTAX) };
}

export function compileEuropePmcQuery(query: WebQuery): CompiledWebQuery {
  return { query: compileBoolean(query, EUROPE_PMC_SYNTAX) };
}

export function compileArxivQuery(query: WebQuery): CompiledWebQuery {
  return { query: compileBoolean(query, ARXIV_SYNTAX) };
}

/** Compiles the boolean expression and leaves the domains to NewsAPI's own parameter. */
export function compileNewsApiQuery(query: WebQuery, maxChars?: number): CompiledWebQuery {
  return {
    query: compileBoolean(query, NEWSAPI_SYNTAX, maxChars),
    domains: validWebHosts(query.domains),
  };
}

function compileBoolean(
  query: WebQuery,
  syntax: BooleanSyntax,
  maxChars = MAX_WEB_QUERY_CHARS,
): string {
  const render = (candidate: WebQuery) => renderBoolean(candidate, syntax);
  return render(fitWebQuery(cleanWebQuery(query), maxChars, render));
}

/**
 * Renders `all AND (any OR any) AND "phrase"` followed by one exclusion per `not` term. The words
 * of one term stay together in their own brackets, and a multi-word exclusion is a phrase.
 */
function renderBoolean(query: WebQuery, syntax: BooleanSyntax): string {
  const group = (parts: string[], separator: string) =>
    parts.length > 1 ? `(${parts.join(separator)})` : parts.join("");
  const conjunction = (terms: readonly string[]) =>
    group(
      terms.flatMap((term) => term.split(" ")).map((word) => syntax.word(word)),
      syntax.conjunction,
    );
  const alternatives = group(
    query.any.map((term) => conjunction([term])),
    " OR ",
  );
  const required = [
    conjunction(query.all),
    alternatives,
    ...query.phrases.map((phrase) => syntax.phrase(phrase)),
  ]
    .filter(Boolean)
    .join(" AND ");
  const excluded = query.not.map((term) =>
    syntax.exclusion(isSingleWord(term) ? syntax.word(term) : syntax.phrase(term)),
  );
  return [required, ...excluded].join(" ");
}
