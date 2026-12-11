import type { WebSearchStage } from "./cascade";
import { detectQueryLanguage, extractSiteFilters } from "./queryContext";
import { webQueryTokenKey } from "./queryKey";
import {
  UNSPACED_SCRIPT,
  sanitizeWebTerm,
  validWebHosts,
  webQueryFromText,
  type WebBatchQuery,
  type WebQuery,
} from "./webQuery";
import type { WebQueryCapabilities } from "./webSources";

export interface WebFacetUnion {
  union: WebQuery | null;
  members: readonly number[];
}

interface Alternative {
  index: number;
  words: string;
  domains: readonly string[];
}

const OWN_OPERATOR = /["“”|]|(?:^|\s)-(?=\S)|\(-|\p{L}+:\S|(?:^|\s)(?:OR|NOT)(?=\s|$)/u;

/**
 * Picks the facets one source can answer with a single OR query: the largest group of `all`-only
 * facets with the same domains, in stage `direct` and for a source that has OR, and at least two of
 * them. A source without grouping takes only single-word facets. A plain facet with its own
 * operators never joins, nor does one whose results could not be told apart by their words.
 */
export function planFacetUnion(
  facets: readonly WebBatchQuery[],
  capabilities: WebQueryCapabilities | undefined,
  stage: WebSearchStage,
): WebFacetUnion {
  const none: WebFacetUnion = { union: null, members: [] };
  if (stage !== "direct" || !capabilities?.or) return none;

  const byDomains = new Map<string, Alternative[]>();
  facets.forEach((facet, index) => {
    const alternative = alternativeOf(facet);
    if (!alternative || (!capabilities.grouping && alternative.words.includes(" "))) return;
    const key = [...alternative.domains].sort().join(" ");
    byDomains.set(key, [...(byDomains.get(key) ?? []), { index, ...alternative }]);
  });
  const [largest = []] = [...byDomains.values()].sort((a, b) => b.length - a.length);
  if (largest.length < 2) return none;

  return {
    union: {
      all: [],
      any: largest.map(({ words }) => words),
      phrases: [],
      not: [],
      domains: largest[0].domains,
    },
    members: largest.map(({ index }) => index),
  };
}

/**
 * Assigns each result to the facet whose text shares the most tokens with its title, snippet and
 * URL. Ties go to the earlier facet, and a result that matches none goes to the first.
 */
export function attributeResults(
  results: readonly { title: string; snippet: string; url: string }[],
  facets: readonly WebBatchQuery[],
): number[] {
  const wanted = facets.map(({ text }) => [...tokensOf(text)]);
  return results.map(({ title, snippet, url }) => {
    const found = tokensOf(`${title} ${snippet} ${url}`);
    const overlaps = wanted.map((tokens) => tokens.filter((token) => found.has(token)).length);
    return Math.max(0, overlaps.indexOf(Math.max(0, ...overlaps)));
  });
}

function alternativeOf({
  text,
  structured,
}: WebBatchQuery): Omit<Alternative, "index"> | undefined {
  if (!structured && hasOwnSyntax(text)) return undefined;
  const { all, any, phrases, not, domains } = structured ?? webQueryFromText(text);
  if (all.length === 0 || any.length + phrases.length + not.length > 0) return undefined;
  const words = all.join(" ");
  return isAttributable(words) ? { words, domains } : undefined;
}

/**
 * False for words that exact tokens cannot match back to a result: scripts written without spaces
 * make one token of a whole run, and Russian words change their endings.
 */
function isAttributable(words: string): boolean {
  return !UNSPACED_SCRIPT.test(words) && detectQueryLanguage(words) !== "ru";
}

/**
 * True when a union would change what plain text asks: it holds a quote, an exclusion, an OR, a
 * `field:` filter or an unusable `site:` value, or sanitising it would lose a symbol such as the
 * `++` of `C++`.
 */
function hasOwnSyntax(text: string): boolean {
  const { query, domains } = extractSiteFilters(text.normalize("NFKC"));
  return (
    OWN_OPERATOR.test(query) ||
    webQueryTokenKey(sanitizeWebTerm(query)) !== webQueryTokenKey(query) ||
    domains.some((domain) => validWebHosts([domain]).length === 0)
  );
}

function tokensOf(text: string): Set<string> {
  return new Set(webQueryTokenKey(text).split(" ").filter(Boolean));
}
