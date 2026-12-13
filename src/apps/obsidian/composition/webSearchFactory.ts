import { Platform } from "obsidian";
import { PluginDebugLogger } from "@adapters/settings";
import { PdfJsTextParser } from "@adapters/extractors";
import {
  createFetchFallbackProviders,
  createWebSearchSources,
  DuckDuckGoSearchProvider,
} from "@adapters/web";
import type { ChatWebPages, SearchProvider, WebSearchSource } from "@application/ports";
import {
  createSearchResultReader,
  FetchFallbackChain,
  indexingSearchProvider,
  WebQueryIntentClassifier,
  WebQueryPlanner,
  WebSearchCache,
  WebSourceHealthTracker,
} from "@application/web";
import { createObsidianRequestFetch, obsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import { DUCKDUCKGO_DESCRIPTOR, isWebSourceActive } from "@core/web";
import { AttestSettings } from "@adapters/settings";
import { ConcurrencyLimiter } from "@shared";

const backgroundConcurrency = Platform.isMobile ? 1 : 3;
const defaultPageReadLimiter = new ConcurrencyLimiter(backgroundConcurrency);
const backgroundPageFetch = createObsidianRequestFetch(
  new ConcurrencyLimiter(backgroundConcurrency),
);

export interface WebSearchFactoryOptions {
  settings: AttestSettings;
  logger: PluginDebugLogger;
  health: WebSourceHealthTracker;
  cache?: WebSearchCache;
  pages?: ChatWebPages;
  stop?: AbortSignal;
  limiter?: ConcurrencyLimiter;

  intentClassifier?: WebQueryIntentClassifier;
}

/** Creates the research web-search planner and its page-fetch fallback chain. */
export function createWebSearchProvider(
  options: WebSearchFactoryOptions,
): SearchProvider | undefined {
  const runtime = {
    fetch: obsidianRequestFetch,
    logger: options.logger,
  };
  const duckDuckGoProfile = options.settings.webSources.find(
    (profile) => profile.sourceId === DUCKDUCKGO_DESCRIPTOR.id,
  );
  const duckDuckGo = new DuckDuckGoSearchProvider({
    ...runtime,
    fetchSupportsManualRedirects: false,
    pdfParser: new PdfJsTextParser(),
  });
  const hubSources = createWebSearchSources(options.settings.webSources, runtime);
  const pool: WebSearchSource[] = [
    ...(isWebSourceActive(duckDuckGoProfile)
      ? [
          Object.assign(duckDuckGo, {
            descriptor: DUCKDUCKGO_DESCRIPTOR,
            activation: duckDuckGoProfile?.activation ?? "auto",
          }),
        ]
      : []),
    ...hubSources,
  ];
  if (pool.length === 0) return undefined;

  const fetchDelegate = new FetchFallbackChain({
    primary: duckDuckGo,
    fallbacks: createFetchFallbackProviders(options.settings.webSources, duckDuckGo, runtime),
    fallbackTimeoutMs: 15_000,
    onFallback: (providerId, failure) =>
      options.logger.logError(failure.ok ? undefined : failure.error, {
        url: `fetch-fallback:${providerId}`,
      }),
  });

  const planner = new WebQueryPlanner({
    registry: { enabledSources: () => pool },
    fetchDelegate,
    health: options.health,
    cache: options.cache,
    ...(options.intentClassifier ? { intentClassifier: options.intentClassifier } : {}),
    onSourceError: (sourceId, error) =>
      options.logger.logError(error, { url: `source:${sourceId}` }),
  });
  if (!options.pages) return planner;
  return indexingSearchProvider(
    planner,
    createSearchResultReader({
      pages: options.pages,
      fetch: duckDuckGo.createPageReader(backgroundPageFetch),
      limiter: options.limiter ?? defaultPageReadLimiter,
      now: Date.now,
      stop: options.stop ?? new AbortController().signal,
    }),
  );
}
