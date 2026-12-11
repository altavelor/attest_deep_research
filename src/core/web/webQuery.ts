import { extractSiteFilters } from "./queryContext";
import { MAX_WEB_QUERY_CHARS } from "./queryPlanning";

export interface WebQuery {
  all: readonly string[];
  any: readonly string[];
  phrases: readonly string[];
  not: readonly string[];
  domains: readonly string[];
}

export interface WebBatchQuery {
  text: string;
  structured?: WebQuery;
}

export const MAX_WEB_QUERY_TERMS = 8;
export const MAX_WEB_QUERY_DOMAINS = 5;

const QUERY_FIELDS = ["all", "any", "phrases", "not", "domains"] as const;
type WebQueryField = (typeof QUERY_FIELDS)[number];

export type WebQueryRejection =
  | "invalid-queries"
  | "query-too-many-terms"
  | "query-too-many-domains"
  | "query-unknown-field"
  | "query-too-long"
  | "missing-query";

export type WebQueryReading =
  { ok: true; query: WebQuery } | { ok: false; code: WebQueryRejection };

const WORD_OPERATORS = new Set(["AND", "OR", "NOT", "NEAR", "ANDNOT"]);
const KEPT_CHAR = /^[\p{L}\p{N}\p{M}'.]$/u;
const WORD_CHAR_BEFORE = "(?:^|[^\\p{L}\\p{N}\\p{M}])";
const WORD_CHAR_AFTER = "(?![\\p{L}\\p{N}\\p{M}])";
const ALPHANUMERIC = /^[\p{L}\p{N}]$/u;
const NUMERIC_TOP_LABEL = /^(?:\p{N}+|0x[\da-f]+)$/u;
const HAS_ALPHANUMERIC = /[\p{L}\p{N}]/u;
const HOST_LABEL = "[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,61}[\\p{L}\\p{N}])?";
const HOST_NAME = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})+$`, "u");
const MAX_HOST_CHARS = 253;
export const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const MIN_NEGATED_TERM_CHARS = 3;

/**
 * Normalises a term to NFKC, then keeps words of letters, digits, combining marks, `'`, `.` and an
 * inner `-`. Every other character, including quotes, brackets, `:`, `|`, `*`, `~`, `^`, `+` and a
 * leading `-`, becomes a space; `site:` tokens are dropped and standalone AND, OR, NOT, NEAR and
 * ANDNOT turn lower case.
 */
export function sanitizeWebTerm(term: string): string {
  const chars = [...extractSiteFilters(term.normalize("NFKC")).query.replace(/[‘’]/g, "'")];
  const kept = chars.map((char, index) => {
    if (KEPT_CHAR.test(char)) return char;
    const inner =
      char === "-" && isAlphanumeric(chars[index - 1]) && isAlphanumeric(chars[index + 1]);
    return inner ? char : " ";
  });
  return kept
    .join("")
    .split(/\s+/)
    .map((word) => word.replace(/^'+|'+$/g, ""))
    .filter((word) => HAS_ALPHANUMERIC.test(word))
    .map((word) => (WORD_OPERATORS.has(word) ? word.toLowerCase() : word))
    .join(" ");
}

/**
 * Validates one `queries` object from the model and sanitises its terms. It names the first
 * rule the object breaks, so the caller can report the matching failure code.
 */
export function readWebQuery(value: unknown): WebQueryReading {
  if (!isPlainRecord(value)) return rejected("invalid-queries");
  if (Object.keys(value).some((key) => !isQueryField(key))) return rejected("query-unknown-field");

  const lists = {} as Record<WebQueryField, string[]>;
  let chars = 0;
  for (const field of QUERY_FIELDS) {
    const list: unknown = Object.prototype.hasOwnProperty.call(value, field)
      ? value[field]
      : undefined;
    if (list === undefined) {
      lists[field] = [];
      continue;
    }
    if (!Array.isArray(list)) return rejected("invalid-queries");
    if (list.length > (field === "domains" ? MAX_WEB_QUERY_DOMAINS : MAX_WEB_QUERY_TERMS)) {
      return rejected(field === "domains" ? "query-too-many-domains" : "query-too-many-terms");
    }
    const entries: string[] = [];
    for (const entry of list as unknown[]) {
      if (typeof entry !== "string") return rejected("invalid-queries");
      if (entry.length > MAX_WEB_QUERY_CHARS) return rejected("query-too-long");
      const text = entry.normalize("NFKC").replace(/\s+/g, " ").trim();
      chars += text.length;
      if (chars > MAX_WEB_QUERY_CHARS) return rejected("query-too-long");
      entries.push(text);
    }
    lists[field] = entries;
  }

  const movedDomains: string[] = [];
  const positive = (entries: string[]): string[] =>
    uniqueTerms(
      entries.map((entry) => {
        const extraction = extractSiteFilters(entry);
        movedDomains.push(...extraction.domains);
        return sanitizeWebTerm(extraction.query);
      }),
    );
  const all = positive(lists.all);
  const any = positive(lists.any);
  const phrases = positive(lists.phrases);
  if (all.length + any.length + phrases.length === 0) return rejected("missing-query");

  return {
    ok: true,
    query: {
      all,
      any,
      phrases,
      not: uniqueTerms(lists.not.map(sanitizeWebTerm)),
      domains: queryHosts([...lists.domains, ...movedDomains]),
    },
  };
}

/** Returns the sanitised query object, or null when the value breaks any rule of the shape. */
export function parseWebQuery(value: unknown): WebQuery | null {
  const reading = readWebQuery(value);
  return reading.ok ? reading.query : null;
}

/** Wraps plain text as a query with one `all` term, moving `site:` filters into `domains`. */
export function webQueryFromText(text: string): WebQuery {
  const extraction = extractSiteFilters(text.normalize("NFKC"));
  return {
    all: uniqueTerms([sanitizeWebTerm(extraction.query)]),
    any: [],
    phrases: [],
    not: [],
    domains: queryHosts(extraction.domains),
  };
}

/**
 * Flattens a query to plain text: `all`, then `any`, then the phrases without quotes, then
 * `site:host` for each domain. The `not` terms never appear in it.
 */
export function webQueryText(query: WebQuery): string {
  return [
    ...query.all,
    ...query.any,
    ...query.phrases,
    ...query.domains.map((domain) => `site:${domain}`),
  ].join(" ");
}

/**
 * Removes results whose title or snippet contains a `not` term of at least 3 characters, ignoring
 * case. Terms match whole words (no letter or digit next to them), except Han, Kana and Thai
 * terms, which have no word spaces and match as substrings.
 */
export function excludeNegatedResults<T extends { title: string; snippet: string }>(
  results: readonly T[],
  not: readonly string[],
): T[] {
  const matchers = not
    .map((term) => term.normalize("NFKC").trim().toLowerCase())
    .filter((term) => [...term].length >= MIN_NEGATED_TERM_CHARS)
    .map(negatedMatcher);
  if (matchers.length === 0) return [...results];
  return results.filter((result) => {
    const text = `${result.title}\n${result.snippet}`.normalize("NFKC");
    return !matchers.some((matches) => matches(text));
  });
}

function negatedMatcher(term: string): (text: string) => boolean {
  if (UNSPACED_SCRIPT.test(term)) {
    return (text) => text.toLowerCase().includes(term);
  }
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const pattern = new RegExp(`${WORD_CHAR_BEFORE}${escaped}${WORD_CHAR_AFTER}`, "iu");
  return (text) => pattern.test(text);
}

function rejected(code: WebQueryRejection): WebQueryReading {
  return { ok: false, code };
}

function isQueryField(key: string): key is WebQueryField {
  return (QUERY_FIELDS as readonly string[]).includes(key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function isAlphanumeric(char: string | undefined): boolean {
  return char !== undefined && ALPHANUMERIC.test(char);
}

function uniqueTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  return terms.filter((term) => {
    const key = term.toLowerCase();
    if (!term || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function queryHosts(candidates: readonly string[]): string[] {
  return validWebHosts(candidates).slice(0, MAX_WEB_QUERY_DOMAINS);
}

/**
 * Lower-cases the candidates and keeps the distinct dotted host names. Wildcards, lists, ports,
 * single labels and numeric addresses are dropped.
 */
export function validWebHosts(candidates: readonly string[]): string[] {
  const hosts = candidates
    .map((candidate) => candidate.normalize("NFKC").trim().toLowerCase().replace(/\.$/, ""))
    .filter(
      (host) => host.length <= MAX_HOST_CHARS && HOST_NAME.test(host) && !isNumericHost(host),
    );
  return uniqueTerms(hosts);
}

function isNumericHost(host: string): boolean {
  return NUMERIC_TOP_LABEL.test(host.slice(host.lastIndexOf(".") + 1));
}
