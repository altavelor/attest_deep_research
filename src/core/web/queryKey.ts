import type { WebQuery } from "./webQuery";

const EDGE_PUNCTUATION = /^[\s.,;:!?]+|[\s.,;:!?]+$/g;
const QUERY_TOKEN = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*|[+#&@]/gu;

/**
 * Reduces a query to its comparable form: NFKC, lower case, collapsed whitespace and no leading
 * or trailing `.,;:!?`. Every other character stays, so operators and quotes survive.
 */
export function normalizeWebQuery(query: string): string {
  return query.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(EDGE_PUNCTUATION, "");
}

/**
 * Returns the sorted, repeat-free words of the normal form (letters, digits and their combining
 * marks) plus its `+`, `#`, `&` and `@` symbols, joined by a space. Queries with the same words in another order share a key,
 * while `C++` and `C#` do not. A query without tokens gives "".
 */
export function webQueryTokenKey(query: string): string {
  const tokens = normalizeWebQuery(query).match(QUERY_TOKEN) ?? [];
  return [...new Set(tokens)].sort().join(" ");
}

export interface WebSearchCacheKeyInput {
  sourceId: string;
  query: string;
  limit: number;
  recency?: string;
  language?: string;
  fingerprint?: string;
  structured?: WebQuery;
}

/**
 * Builds the cache key of one source request from everything that changes what the source
 * returns. The intent is left out because a source's request does not depend on it; a structured
 * query adds its five lists, each normalised, repeat-free and sorted, so list order does not matter.
 */
export function webSearchCacheKey(input: WebSearchCacheKeyInput): string {
  return JSON.stringify([
    input.sourceId,
    normalizeWebQuery(input.query),
    input.limit,
    input.recency ?? "",
    input.language ?? "",
    input.fingerprint ?? "",
    ...(input.structured ? [canonicalWebQuery(input.structured)] : []),
  ]);
}

function canonicalWebQuery(query: WebQuery): string[][] {
  return [query.all, query.any, query.phrases, query.not, query.domains].map((list) =>
    [...new Set(list.map(normalizeWebQuery))].sort(),
  );
}
