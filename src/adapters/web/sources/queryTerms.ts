import { sanitizeWebTerm, validWebHosts, type WebQuery } from "@core/web";

const OPERATOR_WORDS = new Set(["and", "or", "not"]);

/** Sanitises every term and domain again, so a compiler never receives text that could act as an operator. */
export function cleanWebQuery(query: WebQuery): WebQuery {
  const clean = (terms: readonly string[]) => terms.map(sanitizeWebTerm).filter(Boolean);
  return {
    all: clean(query.all),
    any: clean(query.any),
    phrases: clean(query.phrases),
    not: clean(query.not),
    domains: validWebHosts(query.domains),
  };
}

export function isSingleWord(term: string): boolean {
  return !term.includes(" ");
}

export function quoted(text: string): string {
  return `"${text}"`;
}

/** Quotes `and`, `or` and `not` for providers that read them as operators in any case. */
export function quoteOperatorWord(word: string): string {
  return OPERATOR_WORDS.has(word.toLowerCase()) ? quoted(word) : word;
}

/**
 * Shortens a query until its rendered form fits, dropping `any` terms from the end and then `not`
 * terms. `all`, `phrases`, `domains` and the last `any` term of a query that requires nothing else
 * are never dropped, so the result can still exceed the limit.
 */
export function fitWebQuery(
  query: WebQuery,
  maxChars: number,
  render: (candidate: WebQuery) => string,
): WebQuery {
  const minAny = query.all.length + query.phrases.length > 0 ? 0 : 1;
  let fitted = query;
  while (render(fitted).length > maxChars) {
    if (fitted.any.length > minAny) {
      fitted = { ...fitted, any: fitted.any.slice(0, -1) };
    } else if (fitted.not.length > 0) {
      fitted = { ...fitted, not: fitted.not.slice(0, -1) };
    } else {
      break;
    }
  }
  return fitted;
}
