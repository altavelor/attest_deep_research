import { ToolParseResult, toolFailure } from "@core/agent";
import {
  MAX_WEB_QUERIES_PER_CALL,
  MAX_WEB_QUERY_CHARS,
  MAX_WEB_QUERY_DOMAINS,
  MAX_WEB_QUERY_TERMS,
  normalizeWebQuery,
  readWebQuery,
  webQueryText,
  webQueryTokenKey,
  type WebQuery,
  type WebQueryRejection,
} from "@core/web";

export interface WebQueryBatch {
  queries: string[];
  structured?: (WebQuery | undefined)[];
}

interface BatchItem {
  text: string;
  structured?: WebQuery;
}

/**
 * Reads the `queries` array of `search_web`, where each item is a keyword string or a structured
 * object. Two items are the same when the token keys of `all` plus `phrases` and of `any`, the sorted
 * `not` terms and the sorted `domains` are equal, so `all` and `any` of the same words both stay.
 */
export function parseQueryBatch(value: unknown): ToolParseResult<WebQueryBatch> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_WEB_QUERIES_PER_CALL) {
    return invalidQueries();
  }

  const items: BatchItem[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry === "string") {
      const text = normalizeQuery(entry);
      if (text.length === 0) return invalidQueries();
      if (text.length > MAX_WEB_QUERY_CHARS) return rejection("query-too-long");
      items.push({ text });
      continue;
    }
    const reading = readWebQuery(entry);
    if (!reading.ok) return rejection(reading.code);
    items.push({ text: webQueryText(reading.query), structured: reading.query });
  }

  const hasObject = items.some((item) => item.structured !== undefined);
  const seen = new Set<string>();
  const kept = items.filter((item) => {
    const key = itemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    ok: true,
    value: {
      queries: kept.map((item) => item.text),
      ...(hasObject ? { structured: kept.map((item) => item.structured) } : {}),
    },
  };
}

function itemKey(item: BatchItem): string {
  const { structured } = item;
  const required = structured ? [...structured.all, ...structured.phrases].join(" ") : item.text;
  return JSON.stringify([
    tokenKeyOf(required),
    (structured?.any ?? []).map(tokenKeyOf).sort(),
    sortedLower(structured?.not),
    sortedLower(structured?.domains),
  ]);
}

function tokenKeyOf(text: string): string {
  return webQueryTokenKey(text) || normalizeWebQuery(text);
}

function sortedLower(list: readonly string[] = []): string[] {
  return list.map((term) => term.toLowerCase()).sort();
}

function normalizeQuery(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function invalidQueries(): ToolParseResult<never> {
  return toolFailure(
    "invalid-queries",
    `\`queries\` must be an array of 1-${MAX_WEB_QUERIES_PER_CALL} items, each a non-empty string or a query object.`,
  );
}

function rejection(code: WebQueryRejection): ToolParseResult<never> {
  switch (code) {
    case "query-too-many-terms":
      return toolFailure(
        code,
        `Each of all, any, phrases and not takes at most ${MAX_WEB_QUERY_TERMS} terms.`,
        false,
        { maxTerms: MAX_WEB_QUERY_TERMS },
      );
    case "query-too-many-domains":
      return toolFailure(code, `domains takes at most ${MAX_WEB_QUERY_DOMAINS} hosts.`, false, {
        maxDomains: MAX_WEB_QUERY_DOMAINS,
      });
    case "query-unknown-field":
      return toolFailure(code, "A query object accepts only all, any, phrases, not and domains.");
    case "query-too-long":
      return toolFailure(code, `Query must not exceed ${MAX_WEB_QUERY_CHARS} characters.`, false, {
        maxChars: MAX_WEB_QUERY_CHARS,
      });
    case "missing-query":
      return toolFailure(code, "A query object needs at least one term in all, any or phrases.");
    case "invalid-queries":
      return invalidQueries();
  }
}
