import { mergeRankedResults } from "@core/web";
import type { SearchProviderResult, WebSearchOptions } from "@application/ports";
import { validatePublicWebUrl } from "@application/sources";
import { applyCallFilters } from "./callFilters";

/**
 * Merges the per-source lists of one query, then ranks the first `limit` results that pass the
 * call's filters. `merged` is the whole list before the filters and the cut.
 */
export function mergeSearchResults(
  lists: readonly SearchProviderResult[][],
  options: Pick<WebSearchOptions, "allowedHosts" | "structured">,
  limit: number,
): { merged: SearchProviderResult[]; limited: SearchProviderResult[] } {
  const merged = mergeRankedResults(lists, (result) => result.source.url, keepLongestText);
  const limited = applyCallFilters(merged, options)
    .slice(0, limit)
    .map((result, index) => ({ ...result, rank: index + 1 }));
  return { merged, limited };
}

function keepLongestText(
  kept: SearchProviderResult,
  duplicate: SearchProviderResult,
): SearchProviderResult {
  const { extractedText } = duplicate;
  const keptLength = typeof kept.extractedText === "string" ? kept.extractedText.length : 0;
  if (typeof extractedText !== "string" || extractedText.length <= keptLength) return kept;
  const keptUrl = validatePublicWebUrl(kept.source.url);
  const duplicateUrl = validatePublicWebUrl(duplicate.source.url);
  if (!keptUrl.ok || !duplicateUrl.ok || keptUrl.url !== duplicateUrl.url) return kept;
  return { ...kept, extractedText, source: { ...kept.source, wasContentFetched: true } };
}
