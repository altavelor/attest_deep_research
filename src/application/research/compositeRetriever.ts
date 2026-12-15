import { RetrieverRefusal, type ResearchRetriever } from "@application/contracts/research";
import type { RetrievalResult } from "@application/contracts/retrieval";
import type { IndexCursorPage } from "@application/ports/retrieval";
import { interleave } from "@core/retrieval";
import { isPageAddress } from "@core/web";
import { redactSensitiveText } from "@shared";

const MAX_VAULT_ERROR_CHARS = 300;

type PageReadMethod =
  | "search"
  | "listIndexSources"
  | "listIndexChunks"
  | "readIndexChunk"
  | "readIndexSection"
  | "findInIndex"
  | "summarizeIndexSource"
  | "getIndexSourceOutline";

export type PageRetriever = Required<Pick<ResearchRetriever, PageReadMethod>> & {
  ownsReference(reference: string): boolean;
};

interface Listing<T> {
  tag: "v" | "p";
  list(cursor: string | undefined, limit: number): Promise<IndexCursorPage<T>>;
}

function staleCursor(): RetrieverRefusal {
  return new RetrieverRefusal(
    "invalid-cursor",
    "The cursor no longer matches the listing; call again without it.",
  );
}

/** Stands for a vault search that failed, so the page hits of the same call are still returned. */
function failedSearch(error: unknown): RetrievalResult {
  const reason = redactSensitiveText(error instanceof Error ? error.message : String(error));
  return {
    chunks: [],
    citations: [],
    usedFallback: false,
    vaultError: reason.slice(0, MAX_VAULT_ERROR_CHARS) || "Vault search failed.",
  };
}

/**
 * Lists two sources one after the other behind one cursor, which names the source it continues in.
 * The total counts both.
 */
async function joinedListing<T>(
  listings: readonly [Listing<T>, Listing<T>],
  cursor: string | undefined,
  limit: number,
): Promise<IndexCursorPage<T>> {
  const at =
    cursor === undefined ? 0 : listings.findIndex(({ tag }) => cursor.startsWith(`${tag}:`));
  if (at < 0) throw staleCursor();
  const [current, other] = [listings[at]!, listings[1 - at]!];
  const page = await current.list(cursor?.slice(2) || undefined, limit);
  const items = [...page.items];
  const room = at === 0 && !page.nextCursor ? limit - items.length : 0;
  const rest = await other.list(undefined, room > 0 ? room : limit).catch((error: unknown) => {
    throw cursor !== undefined && error instanceof RetrieverRefusal ? staleCursor() : error;
  });
  let next = page.nextCursor ? `${current.tag}:${page.nextCursor}` : undefined;
  if (room > 0) {
    items.push(...rest.items);
    if (rest.nextCursor) next = `${other.tag}:${rest.nextCursor}`;
  } else if (at === 0 && !next && rest.items.length > 0) {
    next = `${other.tag}:`;
  }
  const [ownTotal, otherTotal] = [totalOf(page), totalOf(rest)];
  return {
    items,
    ...(next ? { nextCursor: next } : {}),
    ...(ownTotal !== undefined && otherTotal !== undefined
      ? { totalCount: ownTotal + otherTotal }
      : {}),
  };
}

/** Counts a listing that came back empty without a total as holding nothing. */
function totalOf({ items, totalCount }: IndexCursorPage<unknown>): number | undefined {
  return totalCount ?? (items.length === 0 ? 0 : undefined);
}

/**
 * Serves the index reads over the vault and the chat's web pages together: an address or a page
 * reference goes to the pages, a vault path to the vault, and a call naming neither covers both.
 * Without a vault retriever the pages are served alone.
 */
export function compositeRetriever(
  pages: PageRetriever,
  vault?: ResearchRetriever,
): ResearchRetriever {
  if (!vault) return pages;
  const byAddress = (path: string): ResearchRetriever => (isPageAddress(path) ? pages : vault);
  const byReference = (reference: string): ResearchRetriever =>
    pages.ownsReference(reference) ? pages : vault;
  const vaultFirst = <T>(
    local: Listing<T>["list"],
    web: Listing<T>["list"],
  ): [Listing<T>, Listing<T>] => [
    { tag: "v", list: local },
    { tag: "p", list: web },
  ];

  return {
    search: async (query, options) => {
      const named = options.sourcePaths?.some(isPageAddress) === true;
      if (options.sourcePaths?.length && !named) return vault.search(query, options);
      const { sourcePaths: _address, ...unnarrowed } = options;
      let failure: { error: unknown } | undefined;
      const [local, web] = await Promise.all([
        vault.search(query, named ? unnarrowed : options).catch((error: unknown) => {
          failure = { error };
          return failedSearch(error);
        }),
        pages.search(query, options),
      ]);
      if (failure && web.chunks.length === 0 && !web.pendingPages) throw failure.error;
      const chunks = interleave([local.chunks, web.chunks]).slice(0, options.limit);
      const ids = new Set(chunks.map((chunk) => chunk.id));
      return {
        ...local,
        chunks,
        citations: [...local.citations, ...web.citations].filter(({ id }) => ids.has(id)),
        usedFallback: local.usedFallback || web.usedFallback,
        ...(web.pendingPages ? { pendingPages: web.pendingPages } : {}),
      };
    },
    listIndexSources: ({ cursor, limit, ...options }) =>
      joinedListing(
        vaultFirst(
          async (inner, size) =>
            (await vault.listIndexSources?.({ ...options, cursor: inner, limit: size })) ?? {
              items: [],
            },
          (inner, size) => pages.listIndexSources({ ...options, cursor: inner, limit: size }),
        ),
        cursor,
        limit,
      ),
    findInIndex: async ({ cursor, limit, ...options }) => {
      const { sourcePath } = options;
      if (sourcePath !== undefined && !isPageAddress(sourcePath)) {
        return (await vault.findInIndex?.({ ...options, cursor, limit })) ?? { items: [] };
      }
      const [local, web] = vaultFirst(
        async (inner, size) => {
          const { sourcePath: _address, ...anywhere } = options;
          return (
            (await vault.findInIndex?.({ ...anywhere, cursor: inner, limit: size })) ?? {
              items: [],
            }
          );
        },
        (inner, size) => pages.findInIndex({ ...options, cursor: inner, limit: size }),
      );
      return joinedListing(sourcePath === undefined ? [local, web] : [web, local], cursor, limit);
    },
    listIndexChunks: async (options) =>
      (await byAddress(options.sourcePath).listIndexChunks?.(options)) ?? { items: [] },
    readIndexChunk: async (options) =>
      (await byReference(options.chunkId).readIndexChunk?.(options)) ?? { chunks: [] },
    readIndexSection: async (options) =>
      (await byReference(options.chunkId).readIndexSection?.(options)) ?? null,
    summarizeIndexSource: async (path, maxSections) =>
      (await byAddress(path).summarizeIndexSource?.(path, maxSections)) ?? null,
    getIndexSourceOutline: async (path) =>
      (await byAddress(path).getIndexSourceOutline?.(path)) ?? null,
    ...vaultOnlyReads(vault),
  };
}

/** Passes on the reads that have no counterpart over web pages, keeping those the vault lacks out. */
function vaultOnlyReads(vault: ResearchRetriever): Omit<ResearchRetriever, PageReadMethod> {
  return {
    ...(vault.getLanguageInventory
      ? { getLanguageInventory: () => vault.getLanguageInventory!() }
      : {}),
    ...(vault.listIndexedUrls
      ? { listIndexedUrls: (options) => vault.listIndexedUrls!(options) }
      : {}),
    ...(vault.getSourceMetadata
      ? { getSourceMetadata: (path) => vault.getSourceMetadata!(path) }
      : {}),
    ...(vault.getSourceSummary
      ? { getSourceSummary: (path) => vault.getSourceSummary!(path) }
      : {}),
    ...(vault.listSharedReferences
      ? { listSharedReferences: (options) => vault.listSharedReferences!(options) }
      : {}),
    ...(vault.findClaims ? { findClaims: (options) => vault.findClaims!(options) } : {}),
    ...(vault.searchIndexByMetadata
      ? { searchIndexByMetadata: (options) => vault.searchIndexByMetadata!(options) }
      : {}),
  };
}
