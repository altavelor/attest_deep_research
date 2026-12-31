import { frequentTerms } from "@adapters/indexing";
import { RetrieverRefusal, type RetrievalResult } from "@application/contracts";
import type {
  FindInIndexOptions,
  IndexChunkListItem,
  IndexChunkListOptions,
  IndexChunkReadOptions,
  IndexCursorPage,
  IndexSectionReadOptions,
  IndexSourceInventoryItem,
  IndexSourceInventoryOptions,
} from "@application/ports";
import type { PageRetriever } from "@application/research";
import type { ChatWebPageFragment, ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { RetrievedChunk, WebSourceReference } from "@core/model";
import { formatCitation, frameMcpTextIf, interleave, type RetrievalOptions } from "@core/retrieval";
import { wholeCharRange, type PageSetLimits } from "@core/web";
import { findInPageFragments } from "./ChatWebPageFind";
import { pageOutlineOf, readPageChunk, readPageSection } from "./ChatWebPageReading";
import {
  ChatWebPageScope,
  findLastFragment,
  invalidPageCursor,
  pageNotInSession,
  pageSource,
  pageVersionTag,
  shownHeadingPath,
  type ChatWebPageScopeOptions,
  type OpenedChatWebPage,
} from "./ChatWebPageScope";

const PREVIEW_CHARS = 500;
const DIVERSIFY_OVER_FETCH = 4;

/** Picks the fragment a passage belongs to: the last to start before it that holds all of it. */
function fragmentAt(
  fragments: readonly ChatWebPageFragment[],
  start: number,
  end: number,
): ChatWebPageFragment | undefined {
  return (
    findLastFragment(fragments, (fragment) => fragment.start <= start && fragment.end >= end) ??
    findLastFragment(fragments, (fragment) => fragment.start <= start && fragment.end > start)
  );
}

/** Names a page for a listing the model reads: the address and origin of MCP text stay out of it. */
function listedSource(record: ChatWebPageRecord): WebSourceReference {
  const { mcp: _origin, ...source } = pageSource(record);
  return record.mcp ? { ...source, url: "" } : source;
}

/** Reports a page gone since a cursor was issued as a stale cursor. */
function resumed<T>(opening: Promise<T>, cursor: string | undefined): Promise<T> {
  return opening.catch((error: unknown) => {
    throw cursor !== undefined && error instanceof RetrieverRefusal ? invalidPageCursor() : error;
  });
}

export interface ChatWebPageRetrieverOptions extends ChatWebPageScopeOptions {
  limits?: Pick<PageSetLimits, "neighbors" | "readChars">;
}

/** Serves the index reads over the web pages stored for one chat, no read exceeding its limits. */
export class ChatWebPageRetriever implements PageRetriever {
  private readonly scope: ChatWebPageScope;
  private readonly neighbors: number;
  private readonly readChars: number;

  constructor(options: ChatWebPageRetrieverOptions) {
    this.scope = new ChatWebPageScope(options);
    this.neighbors = options.limits?.neighbors ?? Infinity;
    this.readChars = options.limits?.readChars ?? Infinity;
  }

  ownsReference(reference: string): boolean {
    return this.scope.ownsReference(reference);
  }

  /**
   * Searches the visible pages. A named address does not narrow the search: the hits of that page
   * are ranked in turn with those of the others.
   */
  async search(query: string, options: RetrievalOptions): Promise<RetrievalResult> {
    const address = options.sourcePaths?.[0];
    const pendingPages = await this.scope.settle(address, options.signal);
    const pages = await this.scope.pages();
    const named = address === undefined ? undefined : this.scope.named(pages, address);
    if (address !== undefined && !named) throw pageNotInSession();
    const groups = (named ? [[named], pages.filter((page) => page !== named)] : [pages]).filter(
      (group) => group.length > 0,
    );
    const limit = options.diversify ? options.limit * DIVERSIFY_OVER_FETCH : options.limit;
    const results = await Promise.all(
      groups.map((group) =>
        this.scope.webPages.search(query, {
          limit,
          evidenceIds: group.map((page) => page.evidenceId),
          hosts: this.scope.hosts,
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      ),
    );

    const opened = new Map<string, OpenedChatWebPage | undefined>();
    const taken = new Set<string>();
    const chunks: RetrievedChunk[] = [];
    for (const hit of interleave(results.map((result) => result.hits))) {
      if (chunks.length >= options.limit) break;
      if (options.diversify && taken.has(hit.evidenceId)) continue;
      const record = pages.find((page) => page.evidenceId === hit.evidenceId);
      if (record && !opened.has(hit.evidenceId)) {
        opened.set(hit.evidenceId, await this.scope.open(record));
      }
      const page = opened.get(hit.evidenceId);
      if (!page?.text.startsWith(hit.text, hit.offset)) continue;
      const range = wholeCharRange(page.text, hit.offset, hit.offset + hit.text.length);
      const fragment = fragmentAt(page.fragments, range.start, range.end);
      if (!fragment) continue;
      taken.add(hit.evidenceId);
      chunks.push({
        id: fragment.id,
        source: pageSource(page.record, page.record.snippet),
        text: page.text.slice(range.start, range.end),
        contentHash: page.record.version,
        score: hit.score,
        page: {
          offset: range.start,
          ordinal: fragment.ordinal,
          fragmentCount: fragment.count,
          headingPath: shownHeadingPath(page.record, fragment.headingPath),
          ...(fragment.pdfPage !== undefined ? { pdfPage: fragment.pdfPage } : {}),
        },
      });
    }
    return {
      chunks,
      citations: chunks.map((chunk) => ({ ...formatCitation(chunk.source), id: chunk.id })),
      usedFallback: chunks.length > 0 && results.every((result) => result.matches === "words"),
      ...(pendingPages > 0 ? { pendingPages } : {}),
    };
  }

  async listIndexSources(
    options: IndexSourceInventoryOptions,
  ): Promise<IndexCursorPage<IndexSourceInventoryItem>> {
    const wanted = options.query?.toLocaleLowerCase();
    const pages = (await this.scope.pages()).filter(
      (page) =>
        (!options.kind || options.kind === "web") &&
        (!options.pathPrefix || page.url.startsWith(options.pathPrefix)) &&
        (!wanted || `${page.url} ${page.title}`.toLocaleLowerCase().includes(wanted)),
    );
    const start =
      options.cursor === undefined
        ? 0
        : pages.findIndex((page) => page.evidenceId === options.cursor);
    if (start < 0) throw invalidPageCursor();
    const items: IndexSourceInventoryItem[] = [];
    for (const page of pages.slice(start, start + options.limit)) {
      items.push(await this.inventoryItem(page));
    }
    const next = pages[start + options.limit];
    return {
      items,
      totalCount: pages.length,
      ...(next ? { nextCursor: next.evidenceId } : {}),
    };
  }

  async listIndexChunks(
    options: IndexChunkListOptions,
  ): Promise<IndexCursorPage<IndexChunkListItem>> {
    const page = await resumed(this.scope.openNamed(options.sourcePath), options.cursor);
    const fragments = page.fragments.filter((fragment) =>
      (options.headingPath ?? []).every((title, depth) => fragment.headingPath[depth] === title),
    );
    const tag = pageVersionTag(page.record);
    const start =
      options.cursor === undefined
        ? 0
        : fragments.findIndex((fragment) => `${fragment.start}@${tag}` === options.cursor);
    if (start < 0) throw invalidPageCursor();
    const next = fragments[start + options.limit];
    return {
      items: fragments.slice(start, start + options.limit).map((fragment) => {
        const range = wholeCharRange(page.text, fragment.start, fragment.end);
        const text = page.text.slice(range.start, range.end);
        const preview = wholeCharRange(text, 0, PREVIEW_CHARS);
        const headings = shownHeadingPath(page.record, fragment.headingPath);
        return {
          chunkId: fragment.id,
          sourcePath: page.record.url,
          chunkIndex: fragment.ordinal,
          title: page.record.title,
          ...(headings.length ? { headingPath: headings } : {}),
          ...(fragment.pdfPage !== undefined ? { pdfPage: fragment.pdfPage } : {}),
          textPreview: frameMcpTextIf(page.record.mcp !== undefined, text.slice(0, preview.end)),
          charCount: text.length,
          source: listedSource(page.record),
        };
      }),
      totalCount: fragments.length,
      ...(next ? { nextCursor: `${next.start}@${tag}` } : {}),
    };
  }

  async readIndexChunk(options: IndexChunkReadOptions) {
    const { page, index } = await this.scope.openFragment(options.chunkId);
    return readPageChunk(page, index, {
      ...options,
      before: Math.min(options.before, this.neighbors),
      after: Math.min(options.after, this.neighbors),
      maxChars: Math.min(options.maxChars, this.readChars),
    });
  }

  async readIndexSection(options: IndexSectionReadOptions) {
    const { page, index } = await resumed(this.scope.openFragment(options.chunkId), options.cursor);
    const maxChars = Math.min(options.maxChars, this.readChars);
    return readPageSection(page, index, { ...options, maxChars });
  }

  findInIndex(options: FindInIndexOptions) {
    return findInPageFragments(this.scope, options);
  }

  async getIndexSourceOutline(sourcePath: string) {
    return pageOutlineOf(await this.scope.openNamed(sourcePath));
  }

  async summarizeIndexSource(sourcePath: string, maxSections: number) {
    const page = await this.scope.openNamed(sourcePath);
    return {
      ...pageOutlineOf(page, maxSections),
      topics: page.record.mcp ? [] : frequentTerms([page.text]),
    };
  }

  private async inventoryItem(record: ChatWebPageRecord): Promise<IndexSourceInventoryItem> {
    const page = await this.scope.open(record);
    return {
      sourcePath: record.url,
      title: record.title,
      kind: "web",
      modifiedTime: Date.parse(record.fetchedAt),
      indexedAt: record.fetchedAt,
      chunkCount: page?.fragments.length ?? 0,
    };
  }
}
