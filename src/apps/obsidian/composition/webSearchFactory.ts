import { linkChatWebPageRead } from "@adapters/chat-web";
import { citedChatWebEvidenceIds, validatePublicWebUrl, webEvidenceId } from "@application/sources";
import {
  CHAT_PAGE_READ_CONCURRENCY,
  ChatPageReader,
} from "@apps/obsidian/ui/chat/sources/ChatPageReader";
import { chatSourceHasUsage, chatSourceWebKey } from "@core/chat/chatSourceRows";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import { PluginDebugLogger } from "@adapters/settings";
import { PdfJsTextParser } from "@adapters/extractors";
import {
  createFetchFallbackProviders,
  createWebSearchSources,
  DuckDuckGoSearchProvider,
} from "@adapters/web";
import type {
  ChatWebPages,
  SearchProvider,
  WebPageReader,
  WebSearchSource,
} from "@application/ports";
import {
  FetchFallbackChain,
  refreshChatWebPage,
  WebQueryIntentClassifier,
  WebQueryPlanner,
  WebSearchCache,
  WebSourceHealthTracker,
} from "@application/web";
import { createObsidianRequestFetch, obsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import {
  DUCKDUCKGO_DESCRIPTOR,
  isWebSourceActive,
  MOBILE_PDF_RESPONSE_BYTES,
  PDF_RESPONSE_BYTES,
} from "@core/web";
import { AttestSettings } from "@adapters/settings";
import { ConcurrencyLimiter } from "@shared";

const foregroundPageFetch = createObsidianRequestFetch(
  new ConcurrencyLimiter(CHAT_PAGE_READ_CONCURRENCY),
  15_000,
);
const foregroundPageReads = new ConcurrencyLimiter(CHAT_PAGE_READ_CONCURRENCY);
const desktopPdfReads = new ConcurrencyLimiter(2);
const mobilePdfReads = new ConcurrencyLimiter(1);

export interface WebSearchFactoryOptions {
  settings: AttestSettings;
  logger: PluginDebugLogger;
  health: WebSourceHealthTracker;
  cache?: WebSearchCache;

  intentClassifier?: WebQueryIntentClassifier;
  isMobile?: boolean;
}

export function createWebPageReader(
  options: Pick<WebSearchFactoryOptions, "settings" | "logger" | "isMobile">,
): WebPageReader {
  const runtime = { fetch: obsidianRequestFetch, logger: options.logger };
  const chain = createPageFetchChain(
    createPageFetchPrimary(runtime, options.isMobile),
    options.settings,
    runtime,
  );
  return { fetchPage: chain.fetchPage.bind(chain), fetchMetadata: chain.fetchMetadata.bind(chain) };
}

function createPageFetchPrimary(
  runtime: { fetch: typeof obsidianRequestFetch; logger: PluginDebugLogger },
  isMobile?: boolean,
): DuckDuckGoSearchProvider {
  return new DuckDuckGoSearchProvider({
    ...runtime,
    fetchSupportsManualRedirects: false,
    pdfParser: new PdfJsTextParser(),
    pdfReads: isMobile ? mobilePdfReads : desktopPdfReads,
  });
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
  const duckDuckGo = createPageFetchPrimary(runtime, options.isMobile);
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
  return planner;
}

/**
 * Lists the stored page IDs a saved chat cites. A chat file that exists but cannot be read, or that
 * was recovered from its previous generation, may hold citations this read does not see, so it is
 * refused and no page is evicted on the strength of an incomplete list.
 */
export async function citedPagesOfSavedChat(
  chats: {
    loadChat(id: string): Promise<{
      sourceRegistry?: ConversationSourceRegistry;
      recoveredFrom?: string;
    } | null>;
    chatFileExists(id: string): Promise<boolean>;
  },
  chatId: string,
): Promise<string[]> {
  const chat = await chats.loadChat(chatId);
  if (chat?.recoveredFrom !== undefined || (!chat && (await chats.chatFileExists(chatId)))) {
    throw new Error("The chat file cannot be read in full, so the pages it cites are unknown.");
  }
  return chat?.sourceRegistry ? citedChatWebEvidenceIds(chat.sourceRegistry) : [];
}

/** Creates the same fallback chain for a deliberate read, even if no search engine is active. */
export function createChatPageReader(
  settings: AttestSettings,
  logger: PluginDebugLogger,
  pages: ChatWebPages,
  registry: ConversationSourceRegistry,
  isMobile = false,
): ChatPageReader {
  const runtime = { fetch: foregroundPageFetch, logger };
  const primary = new DuckDuckGoSearchProvider({
    ...runtime,
    fetchSupportsManualRedirects: false,
    pdfParser: new PdfJsTextParser(),
    pdfReads: isMobile ? mobilePdfReads : desktopPdfReads,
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
          maxPdfResponseBytes: isMobile ? MOBILE_PDF_RESPONSE_BYTES : PDF_RESPONSE_BYTES,
        }),
    };
  }, foregroundPageReads);
}

/** Gives the sources view a chat's pages and a reader, which the view offers only while the web index is on. */
export function openChatWebSources(
  settings: AttestSettings,
  logger: PluginDebugLogger,
  pages: ChatWebPages,
  registry: ConversationSourceRegistry,
  isMobile = false,
): { pages: ChatWebPages; limitMb: number; reader: ChatPageReader } {
  return {
    pages,
    limitMb: settings.webIndex.chatLimitMb,
    reader: createChatPageReader(settings, logger, pages, registry, isMobile),
  };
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
