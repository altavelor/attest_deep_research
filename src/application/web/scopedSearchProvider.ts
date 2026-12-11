import type { SearchProvider, WebRequestMeter } from "@application/ports";
import { WebRequestLedger } from "./WebRequestLedger";

/**
 * Binds a search provider to a new ledger that rolls up into the parent meter.
 * Searches and batches are metered into the ledger, fetch and label methods are forwarded
 * as they are, and nested scopes roll up into this one.
 */
export function scopeSearchProvider(base: SearchProvider, parent: WebRequestMeter): SearchProvider {
  const ledger = new WebRequestLedger(parent);
  return {
    search: (query, options) => base.search(query, { ...options, meter: ledger }),
    ...(base.searchBatch
      ? {
          searchBatch: (queries, options) =>
            base.searchBatch!(queries, { ...options, meter: ledger }),
        }
      : {}),
    scoped: () => scopeSearchProvider(base, ledger),
    requestTotals: () => ledger.totals(),
    ...(base.searchSourceLabels
      ? { searchSourceLabels: (query, options) => base.searchSourceLabels!(query, options) }
      : {}),
    ...(base.fetchPage ? { fetchPage: (url, options) => base.fetchPage!(url, options) } : {}),
    ...(base.fetchMetadata
      ? { fetchMetadata: (url, options) => base.fetchMetadata!(url, options) }
      : {}),
    ...(base.fetchDocument
      ? { fetchDocument: (url, options) => base.fetchDocument!(url, options) }
      : {}),
  };
}
