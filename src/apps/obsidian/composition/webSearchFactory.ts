import { linkChatWebPageRead } from "@adapters/chat-web";
import { validatePublicWebUrl, webEvidenceId } from "@application/sources";
import {
  CHAT_PAGE_READ_CONCURRENCY,
  ChatPageReader,
} from "@apps/obsidian/ui/chat/sources/ChatPageReader";
import { chatSourceHasUsage, chatSourceWebKey } from "@core/chat/chatSourceRows";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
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
  refreshChatWebPage,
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
const foregroundPageFetch = createObsidianRequestFetch(
  new ConcurrencyLimiter(CHAT_PAGE_READ_CONCURRENCY),
  15_000,
);
const foregroundPageReads = new ConcurrencyLimiter(CHAT_PAGE_READ_CONCURRENCY);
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

  const fetchDelegate = createPageFetchChain(duckDuckGo, options.settings, runtime);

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

/** Resolves the stored page IDs for web citations, including citations used only by artifacts. */
export function citedChatWebEvidenceIds(registry: ConversationSourceRegistry): string[] {
  const ids = new Set<string>();
  for (const source of registry.sources) {
    if (source.identity.kind !== "web") continue;
    for (const revision of source.revisions) {
      if (!revision.usages.length) continue;
      for (const { source: chunkSource } of revision.chunks) {
        if (chunkSource.kind !== "web") continue;
        const safe = validatePublicWebUrl(chunkSource.url);
        if (safe.ok) ids.add(webEvidenceId(safe.url));
      }
    }
  }
  return [...ids];
}

/** Creates the same fallback chain for a deliberate read, even if no search engine is active. */
export function createChatPageReader(
  settings: AttestSettings,
  logger: PluginDebugLogger,
  pages: ChatWebPages,
  registry: ConversationSourceRegistry,
): ChatPageReader {
  const runtime = { fetch: foregroundPageFetch, logger };
  const primary = new DuckDuckGoSearchProvider({
    ...runtime,
    fetchSupportsManualRedirects: false,
    pdfParser: new PdfJsTextParser(),
  });
  const chain = createPageFetchChain(primary, settings, runtime);
  const citedUrls = new Set(
    registry.sources
      .filter((source) => source.identity.kind === "web" && chatSourceHasUsage(source))
      .map((source) => chatSourceWebKey(source.identity.canonicalKey)),
  );
  return new ChatPageReader((url, signal) => {
    const safe = validatePublicWebUrl(url);
    if (!safe.ok) return undefined;
    const evidenceId = webEvidenceId(safe.url);
    const read = linkChatWebPageRead(pages, evidenceId, signal);
    return {
      ...read,
      run: () =>
        refreshChatWebPage(pages, chain.fetchPage.bind(chain), safe.url, {
          evidenceId,
          signal: read.signal,
          cited: citedUrls.has(chatSourceWebKey(safe.url)),
        }),
    };
  }, foregroundPageReads);
}

function createPageFetchChain(
  duckDuckGo: DuckDuckGoSearchProvider,
  settings: AttestSettings,
  runtime: { fetch: typeof obsidianRequestFetch; logger: PluginDebugLogger },
): FetchFallbackChain {
  const { logger } = runtime;
  return new FetchFallbackChain({
    primary: duckDuckGo,
    fallbacks: createFetchFallbackProviders(settings.webSources, duckDuckGo, runtime),
    fallbackTimeoutMs: 15_000,
    onFallback: (providerId, failure) =>
      logger.logError(failure.ok ? undefined : failure.error, {
        url: `fetch-fallback:${providerId}`,
      }),
  });
}
