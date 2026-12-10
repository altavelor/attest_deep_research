import { excludeNegatedResults, hostAllowed } from "@core/web";
import type { SearchProviderResult, WebSearchOptions } from "@application/ports";

/** Drops the results that the call's host allow-list or its `not` terms rule out, keeping their order. */
export function applyCallFilters(
  results: readonly SearchProviderResult[],
  { allowedHosts = [], structured }: Pick<WebSearchOptions, "allowedHosts" | "structured">,
): SearchProviderResult[] {
  const onAllowedHosts = results.filter((result) => hostAllowed(result.source.url, allowedHosts));
  return excludeNegatedResults(
    onAllowedHosts.map((result) => ({
      result,
      title: result.source.title ?? "",
      snippet: result.source.snippet ?? "",
    })),
    structured?.not ?? [],
  ).map(({ result }) => result);
}
