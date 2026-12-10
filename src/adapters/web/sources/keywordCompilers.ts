import { MAX_WEB_QUERY_CHARS, type WebQuery } from "@core/web";
import { cleanWebQuery, fitWebQuery, isSingleWord, quoted } from "./queryTerms";
import type { CompiledWebQuery } from "./types";

/** Compiles to Brave's `q` operators: quoted phrases, uppercase OR and NOT, and `site:`. */
export function compileBraveQuery(query: WebQuery): CompiledWebQuery {
  return { query: compileFitted(query, renderBrave) };
}

/** Compiles to CirrusSearch keywords with `-term` exclusions, which has no usable OR. */
export function compileWikipediaQuery(query: WebQuery): CompiledWebQuery {
  return { query: compileFitted(query, renderWikipedia) };
}

/**
 * Compiles to Google Programmable Search, where alternatives, exclusions and the first phrase have
 * their own parameters. A query that requires nothing but alternatives keeps them in `q`, so that
 * `q` is never empty.
 */
export function compileGoogleCseQuery(query: WebQuery): CompiledWebQuery {
  const cleaned = cleanWebQuery(query);
  const fitted = usesOrTerms(cleaned)
    ? cleaned
    : {
        ...cleaned,
        any: fitWebQuery({ ...cleaned, not: [] }, MAX_WEB_QUERY_CHARS, renderGoogleCse).any,
      };
  const [exactTerms] = fitted.phrases;
  return {
    query: renderGoogleCse(fitted),
    params: {
      ...(usesOrTerms(fitted) && fitted.any.length > 0 ? { orTerms: fitted.any.join(" ") } : {}),
      ...(fitted.not.length > 0 ? { excludeTerms: fitted.not.map(asOperand).join(" ") } : {}),
      ...(exactTerms ? { exactTerms } : {}),
    },
  };
}

function compileFitted(query: WebQuery, render: (candidate: WebQuery) => string): string {
  return render(fitWebQuery(cleanWebQuery(query), MAX_WEB_QUERY_CHARS, render));
}

function renderBrave(query: WebQuery): string {
  const phrases = new Set(query.phrases.map((phrase) => phrase.toLowerCase()));
  const mergeable = query.any.every(
    (term) => isSingleWord(term) || phrases.has(term.toLowerCase()),
  );
  return joinParts([
    ...query.all,
    ...query.phrases.map(quoted),
    ...(mergeable ? [query.any.map(asOperand).join(" OR ")] : query.any),
    ...query.not.map((term) => `NOT ${asOperand(term)}`),
    ...siteFilters(query.domains),
  ]);
}

function renderWikipedia(query: WebQuery): string {
  return joinParts([
    ...query.all,
    ...query.any,
    ...query.phrases,
    ...query.not.map((term) => `-${asOperand(term)}`),
  ]);
}

function renderGoogleCse(query: WebQuery): string {
  const alternatives = query.any.every(isSingleWord) ? [query.any.join(" OR ")] : query.any;
  return joinParts([
    ...query.all,
    ...query.phrases.map(quoted),
    ...(usesOrTerms(query) ? [] : alternatives),
    ...siteFilters(query.domains),
  ]);
}

function usesOrTerms(query: WebQuery): boolean {
  return query.all.length + query.phrases.length > 0 && query.any.every(isSingleWord);
}

function asOperand(term: string): string {
  return isSingleWord(term) ? term : quoted(term);
}

/** Keeps the first host only: several `site:` operators are ANDed by these engines and match nothing. */
function siteFilters(domains: readonly string[]): string[] {
  return domains.slice(0, 1).map((domain) => `site:${domain}`);
}

function joinParts(parts: readonly string[]): string {
  return parts.filter(Boolean).join(" ");
}
