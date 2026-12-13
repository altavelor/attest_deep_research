import { DEFAULT_CHUNK_LENGTH, DEFAULT_CHUNK_OVERLAP } from "@adapters/extractors";
import {
  buildKeywordPostingLookup,
  buildKeywordPostingRows,
  DEFAULT_KEYWORD_MIN_TOKEN_LENGTH,
  rankKeywordLookup,
  tokenizeForKeywordIndex,
} from "@adapters/indexing";
import { RetrievalService } from "@adapters/retrieval";
import type { ChatWebSearchOptions, ChatWebSearchResult } from "@application/ports";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { ExtractedChunk, RetrievedChunk } from "@core/model";
import { subAgentHostAllowed } from "@core/research/subAgent";
import type { ChatWebPageFiles } from "./ChatWebPageFiles";
import {
  chatWebTextChunks,
  EMBEDDING_CHAR_LIMIT,
  type ChatWebEmbedding,
} from "./ChatWebPageVectors";

type Pages = Map<string, ChatWebPageRecord>;
const minTokenLength = DEFAULT_KEYWORD_MIN_TOKEN_LENGTH;
const empty = (): ChatWebSearchResult => ({ hits: [], matches: "words" });

interface SearchAccess {
  prepare(model: string): Promise<boolean>;
  query(model: string, embedding: number[]): Promise<RetrievedChunk[]>;
  read<T>(run: (pages: Pages) => T | Promise<T>): Promise<T>;
  currentModel(model: string): boolean;
}

type KeywordData = Awaited<ReturnType<ChatWebPageSearch["buildKeywords"]>>;

interface KeywordChunk extends ExtractedChunk {
  offset: number;
  shifted?: { offset: number; text: string; terms: string[] };
}

export class ChatWebPageSearch {
  private cache?: { pages: Pages; size: number; overlap: number; data: KeywordData };
  private readonly attempted = new Set<string>();
  private model?: string;

  constructor(
    private readonly files: ChatWebPageFiles,
    private readonly embed: (page: ChatWebPageRecord, config: ChatWebEmbedding) => Promise<void>,
    private readonly warn: (error: unknown) => void,
  ) {}

  reset(): void {
    this.attempted.clear();
    this.cache = undefined;
  }

  forgetPage(id: string): void {
    this.attempted.delete(id);
    this.cache = undefined;
  }

  async search(
    query: string,
    options: ChatWebSearchOptions,
    config: ChatWebEmbedding | null,
    signal: AbortSignal,
    access: SearchAccess,
  ): Promise<ChatWebSearchResult> {
    if (
      signal.aborted ||
      !query.trim() ||
      !Number.isSafeInteger(options.limit) ||
      options.limit <= 0
    ) {
      return empty();
    }
    const ids = options.evidenceIds && new Set(options.evidenceIds);
    const hosts = options.hosts?.slice() ?? [];
    const allowed = (chunk: ExtractedChunk, pages: Pages) => {
      if (chunk.source.kind !== "web") return false;
      const page = pages.get(chunk.source.id);
      return Boolean(
        page &&
        page.state !== "failed" &&
        page.version === chunk.contentHash &&
        page.url === chunk.source.url &&
        (!ids || ids.has(page.evidenceId)) &&
        subAgentHostAllowed(page.url, hosts) &&
        subAgentHostAllowed(page.finalUrl, hosts),
      );
    };

    const ready =
      !options.wordsOnly &&
      config &&
      access.prepare(config.model).then(
        (available) => ({ available }),
        (error: unknown) => ({ available: false, error }),
      );
    let rankedByMeaning = false;
    const wordHits = new Map<string, RetrievedChunk & { offset: number }>();
    const retrieval = new RetrievalService({
      embeddingModel: config?.model ?? "",
      embeddings: {
        embed: async (request) => {
          if (options.wordsOnly) return { model: request.model, embeddings: [] };
          if (!config || !ready) throw new Error("Chat web embeddings are unavailable.");
          const status = await ready;
          if (!status.available) {
            throw "error" in status ? status.error : new Error("Chat web vectors are empty.");
          }
          if (signal.aborted) throw new DOMException("Aborted", "AbortError");
          const response = await config.client.embed(request);
          const vector = response.embeddings[0];
          if (!vector?.length || !vector.every(Number.isFinite)) {
            throw new Error("The chat web query embedder returned an invalid vector.");
          }
          return response;
        },
      },
      indexStore: {
        initialize: async () => {
          await ready;
        },
        query: (vector, limit) =>
          access.read(async (pages) => {
            if (!config || signal.aborted) return [];
            const vectors = await access.query(config.model, vector);
            if (!vectors.length) throw new Error("Chat web vectors are empty.");
            const chunks = vectors.filter((chunk) => allowed(chunk, pages)).slice(0, limit);
            rankedByMeaning = chunks.length > 0;
            return chunks;
          }),
      },
      keyword: {
        searchKeywords: (phrase, { limit }) =>
          access.read(async (pages) => {
            if (signal.aborted) return [];
            if (!options.wordsOnly && config && access.currentModel(config.model)) {
              this.repair(pages, config);
            }
            const { lookup, chunks } = await this.keywordData(pages, config, signal);
            if (signal.aborted) return [];
            const terms = new Set(tokenizeForKeywordIndex(phrase, minTokenLength));
            const matches = rankKeywordLookup(phrase, lookup, minTokenLength, chunks.size);
            const hits: RetrievedChunk[] = [];
            for (const { chunkId, score } of matches) {
              const { shifted, ...chunk } = chunks.get(chunkId)!;
              if (!allowed(chunk, pages)) continue;
              const hit = shifted?.terms.some((term) => terms.has(term))
                ? { ...chunk, score, offset: shifted.offset, text: shifted.text }
                : { ...chunk, score };
              hits.push(hit);
              wordHits.set(chunkId, hit);
              if (hits.length >= limit) break;
            }
            return hits;
          }),
      },
    });
    try {
      const { chunks, semanticError } = await retrieval.search(query, {
        limit: options.limit,
        includeWebResults: true,
        signal,
      });
      if (signal.aborted) return empty();
      if (semanticError && !options.wordsOnly) this.warn(new Error(semanticError));
      return await access.read((pages) =>
        signal.aborted
          ? empty()
          : {
              hits: chunks
                .filter((chunk) => allowed(chunk, pages))
                .map((chunk) => {
                  const wordHit = wordHits.get(chunk.id);
                  const matched = wordHit && allowed(wordHit, pages) ? wordHit : undefined;
                  return {
                    evidenceId: chunk.source.id,
                    offset:
                      matched?.offset ?? Number(chunk.id.slice(chunk.id.lastIndexOf("#") + 1)),
                    text: matched?.text ?? chunk.text,
                    score: chunk.score,
                  };
                }),
              matches: rankedByMeaning ? "meaning-and-words" : "words",
            },
      );
    } catch (error) {
      if (!signal.aborted) this.warn(error);
      return empty();
    }
  }

  private repair(pages: Pages, config: ChatWebEmbedding): void {
    if (config.model !== this.model) {
      this.model = config.model;
      this.attempted.clear();
    }
    for (const page of pages.values()) {
      if (page.state !== "words-only" || this.attempted.has(page.evidenceId)) continue;
      this.attempted.add(page.evidenceId);
      void this.embed(page, config);
    }
  }

  private async keywordData(
    pages: Pages,
    config: ChatWebEmbedding | null,
    signal: AbortSignal,
  ): Promise<KeywordData> {
    const requestedSize = config?.chunkSize ?? DEFAULT_CHUNK_LENGTH;
    const size =
      Number.isSafeInteger(requestedSize) && requestedSize > 0
        ? requestedSize
        : DEFAULT_CHUNK_LENGTH;
    const overlap = config?.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP;
    if (this.cache?.pages === pages && this.cache.size === size && this.cache.overlap === overlap) {
      return this.cache.data;
    }
    const data = await this.buildKeywords(pages, size, overlap, signal);
    if (!signal.aborted) this.cache = { pages, size, overlap, data };
    return data;
  }

  private async buildKeywords(
    pages: Pages,
    chunkSize: number,
    chunkOverlap: number,
    signal: AbortSignal,
  ) {
    const chunks = new Map<string, KeywordChunk>();
    const rows = [];
    for (const page of pages.values()) {
      if (signal.aborted) break;
      const text = await this.files.text(page.evidenceId);
      if (!text) continue;
      const size = { chunkSize, chunkOverlap };
      const parts = [
        ...chatWebTextChunks(page, text.slice(0, EMBEDDING_CHAR_LIMIT), size),
        ...chatWebTextChunks(page, text.slice(EMBEDDING_CHAR_LIMIT), size, EMBEDDING_CHAR_LIMIT),
      ];
      const leadingWord = crossingWordFinder(text);
      const trailingWord = crossingWordFinder(text);
      const postingChunks = parts.map(({ offset, ...chunk }) => {
        const first = leadingWord(offset);
        const last = trailingWord(offset + chunk.text.length);
        const start = first ? first.index + first[0].length : offset;
        const end = last ? last.index + last[0].length : offset + chunk.text.length;
        const stored: KeywordChunk = {
          ...chunk,
          offset,
          text: text.slice(offset, Math.min(end, offset + chunkSize)),
        };
        if (last && last[0].length <= chunkSize && end > offset + chunkSize) {
          stored.shifted = {
            offset: end - chunkSize,
            text: text.slice(end - chunkSize, end),
            terms: tokenizeForKeywordIndex(last[0], minTokenLength),
          };
        }
        chunks.set(chunk.id, stored);
        return { ...chunk, text: text.slice(start, end) };
      });
      rows.push(buildKeywordPostingRows(postingChunks, minTokenLength));
    }
    return { chunks, lookup: buildKeywordPostingLookup(rows) };
  }
}

/** Finds tokens that extend beyond successive chunk boundaries. */
function crossingWordFinder(text: string): (offset: number) => RegExpExecArray | undefined {
  const words = /[\p{L}\p{N}_]+/gu;
  let next = words.exec(text);
  return (offset) => {
    while (next && words.lastIndex <= offset) next = words.exec(text);
    return next && next.index < offset ? next : undefined;
  };
}
