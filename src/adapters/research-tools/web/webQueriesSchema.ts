import {
  MAX_WEB_QUERIES_PER_CALL,
  MAX_WEB_QUERY_CHARS,
  MAX_WEB_QUERY_DOMAINS,
  MAX_WEB_QUERY_TERMS,
} from "@core/web";

function termList(description: string, maxItems: number): Record<string, unknown> {
  return {
    type: "array",
    maxItems,
    items: { type: "string", maxLength: MAX_WEB_QUERY_CHARS },
    description,
  };
}

/** JSON schema of the `queries` argument: each item is a keyword string or a query object. */
export function webQueriesSchema(): Record<string, unknown> {
  return {
    type: "array",
    maxItems: MAX_WEB_QUERIES_PER_CALL,
    description:
      `Up to ${MAX_WEB_QUERIES_PER_CALL} distinct queries answered in this one call; use instead of ` +
      "`query` when the question has several independent facets, and do not reword a query you " +
      "already ran. Each item is a plain keyword string, sent as written, or an object with `all`, " +
      "`any`, `phrases`, `not` and `domains`, whose terms are sanitised: put a name such as C++ in " +
      `a plain string. All strings of one item together stay within ${MAX_WEB_QUERY_CHARS} characters.`,
    items: {
      anyOf: [
        { type: "string", maxLength: MAX_WEB_QUERY_CHARS },
        {
          type: "object",
          additionalProperties: false,
          properties: {
            all: termList(
              "Keyword groups that must all match; the words of one group must co-occur.",
              MAX_WEB_QUERY_TERMS,
            ),
            any: termList(
              "Alternative keyword groups; a result may match any one of them.",
              MAX_WEB_QUERY_TERMS,
            ),
            phrases: termList("Exact phrases, written without quotes.", MAX_WEB_QUERY_TERMS),
            not: termList(
              "Words to exclude; results mentioning them are dropped.",
              MAX_WEB_QUERY_TERMS,
            ),
            domains: termList(
              "Host names to prefer, for example imf.org; only some sources honour them, so check each result's host.",
              MAX_WEB_QUERY_DOMAINS,
            ),
          },
        },
      ],
    },
  };
}
