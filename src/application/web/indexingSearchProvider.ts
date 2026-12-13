import type { SearchProvider, SearchProviderResult } from "@application/ports";

/** Starts background reads for every result while preserving the provider's other capabilities. */
export function indexingSearchProvider(
  base: SearchProvider,
  onResults: (results: readonly SearchProviderResult[], allowedHosts?: readonly string[]) => void,
): SearchProvider {
  const queueResults = (results: readonly SearchProviderResult[], hosts?: readonly string[]) => {
    try {
      void Promise.resolve(onResults(results, hosts)).catch(() => {});
    } catch {
      return;
    }
  };
  return {
    search: async (query, options) => {
      const results = await base.search(query, options);
      queueResults(results, options?.allowedHosts);
      return results;
    },
    ...(base.searchBatch
      ? {
          searchBatch: async (queries, options) => {
            const outcomes = await base.searchBatch!(queries, options);
            if (Array.isArray(outcomes)) {
              for (const outcome of outcomes) queueResults(outcome?.results, options?.allowedHosts);
            }
            return outcomes;
          },
        }
      : {}),
    ...(base.scoped ? { scoped: () => indexingSearchProvider(base.scoped!(), onResults) } : {}),
    ...(base.requestTotals ? { requestTotals: base.requestTotals.bind(base) } : {}),
    ...(base.searchSourceLabels ? { searchSourceLabels: base.searchSourceLabels.bind(base) } : {}),
    ...(base.fetchPage ? { fetchPage: base.fetchPage.bind(base) } : {}),
    ...(base.fetchMetadata ? { fetchMetadata: base.fetchMetadata.bind(base) } : {}),
    ...(base.fetchDocument ? { fetchDocument: base.fetchDocument.bind(base) } : {}),
  };
}
