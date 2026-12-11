import type { SearchProvider, WebSearchOptions } from "@application/ports";
import type { WebSearchInput } from "@application/research";

export type QueryResponse = { failed: true } | { failed: false; results: unknown };

/**
 * Sends the queries of one `search_web` call, as one batch when the provider takes batches and one by
 * one otherwise. Responses follow the order of the queries; an abort ends the one-by-one loop early.
 */
export async function askProvider(
  provider: SearchProvider,
  { queries, structured }: Pick<WebSearchInput, "queries" | "structured">,
  options: WebSearchOptions,
): Promise<QueryResponse[]> {
  if (provider.searchBatch) {
    try {
      const outcomes = await provider.searchBatch(
        queries.map((text, index) => {
          const own = structured?.[index];
          return own ? { text, structured: own } : { text };
        }),
        options,
      );
      return queries.map((_, index) => {
        const outcome = outcomes?.[index];
        return outcome?.failed === true
          ? { failed: true }
          : { failed: false, results: outcome?.results };
      });
    } catch {
      return queries.map(() => ({ failed: true }));
    }
  }

  const responses: QueryResponse[] = [];
  const { onSourceSelection } = options;
  for (const [index, query] of queries.entries()) {
    if (options.signal?.aborted) break;
    const own = structured?.[index];
    try {
      const results = await provider.search(query, {
        ...options,
        ...(onSourceSelection
          ? { onSourceSelection: (selection) => onSourceSelection({ ...selection, query }) }
          : {}),
        ...(own ? { structured: own } : {}),
      });
      responses.push({ failed: false, results });
    } catch {
      responses.push({ failed: true });
    }
  }
  return responses;
}
