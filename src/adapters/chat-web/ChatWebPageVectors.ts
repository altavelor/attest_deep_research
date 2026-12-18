import { DEFAULT_CHUNK_LENGTH, DEFAULT_CHUNK_OVERLAP, splitText } from "@adapters/extractors";
import {
  FileVectorIndexStore,
  isFileVectorManifest,
  readJsonIndexFile,
  textForEmbedding,
  type FileVectorManifest,
} from "@adapters/indexing";
import type { FileSystemPort, IndexStoreMetadata } from "@application/ports";
import type { EmbeddingProviderClient } from "@core/agent/protocol";
import { storedMcpOrigin, type ChatWebPageRecord } from "@core/chat/chatWebPage";
import { isAttestError } from "@core/errors";
import type {
  EmbeddedChunk,
  ExtractedChunk,
  RetrievedChunk,
  WebSourceReference,
} from "@core/model";
import { chatFolderSize } from "./ChatWebPageFiles";

export const EMBEDDING_CHAR_LIMIT = 200_000;
const PROFILE_ID = "chat-web";
const SHARD_COUNT = 4;

export interface ChatWebEmbedding {
  client: EmbeddingProviderClient;
  model: string;
  key: string;
  chunkSize: number;
  chunkOverlap: number;
  batchSize: number;
}

export type ChatWebChunking = Pick<ChatWebEmbedding, "chunkSize" | "chunkOverlap">;

export class ChatWebPageVectors {
  private store: FileVectorIndexStore | undefined;
  private metadata: IndexStoreMetadata | undefined;

  constructor(
    private readonly fileSystem: FileSystemPort,
    private readonly folder: string,
    private readonly now: () => Date,
    private readonly resetRecords: () => Promise<void>,
  ) {}

  async existing(model: string): Promise<FileVectorIndexStore | undefined> {
    if (this.metadata?.embeddingModel === model) return this.getStore();
    try {
      const store = this.getStore();
      const manifest = await readJsonIndexFile<FileVectorManifest | null>(
        this.fileSystem,
        store.pathFor("manifest.json"),
        isFileVectorManifest,
        null,
      );
      if (!manifest) {
        await this.resetRecords();
        return undefined;
      }
      await this.initialize({
        embeddingModel: model,
        embeddingDimensions: manifest.embeddingDimensions,
      });
      return store;
    } catch (error) {
      await this.resetAfterReadError(error);
      return undefined;
    }
  }

  async write(
    page: ChatWebPageRecord,
    chunks: EmbeddedChunk[],
    metadata: IndexStoreMetadata,
  ): Promise<void> {
    try {
      await this.initialize(metadata);
    } catch (error) {
      await this.resetAfterReadError(error);
      await this.initialize(metadata);
    }
    const writer = await this.getStore().beginWrite();
    await writer.deleteBySourcePath(page.url, page.evidenceId);
    await writer.upsert(chunks);
    await writer.commit();
    await this.removeKeywordFiles();
  }

  async remove(page: ChatWebPageRecord): Promise<void> {
    try {
      const store = this.getStore();
      await store.deleteBySourcePath(page.url, page.evidenceId);
      if ((await store.loadSourceSnapshots()).length === 0) {
        await store.clear();
        await this.resetRecords();
        this.forget();
      } else {
        await this.removeKeywordFiles();
      }
    } catch (error) {
      await this.resetAfterReadError(error);
    }
  }

  async query(model: string, embedding: number[]): Promise<RetrievedChunk[] | undefined> {
    const store = await this.existing(model);
    if (!store) return [];
    try {
      return await store.query(embedding, Number.MAX_SAFE_INTEGER);
    } catch (error) {
      await this.resetAfterReadError(error);
      return undefined;
    }
  }

  private async removeKeywordFiles(): Promise<void> {
    const keywords = `${this.folder}/keywords`;
    if (await this.fileSystem.exists(keywords)) {
      await this.fileSystem.removeFolder(keywords, { recursive: true });
    }
  }

  size(): Promise<number> {
    return chatFolderSize(this.fileSystem, this.folder);
  }

  forget(): void {
    this.store = undefined;
    this.metadata = undefined;
  }

  private async initialize(metadata: IndexStoreMetadata): Promise<void> {
    if (
      this.metadata?.embeddingModel === metadata.embeddingModel &&
      this.metadata.embeddingDimensions === metadata.embeddingDimensions
    )
      return;
    await this.getStore().initialize(metadata);
    this.metadata = metadata;
  }

  private getStore(): FileVectorIndexStore {
    return (this.store ??= new FileVectorIndexStore({
      fileSystem: this.fileSystem,
      folder: this.folder,
      profileId: PROFILE_ID,
      shardCount: SHARD_COUNT,
      keywordIndex: false,
      now: this.now,
    }));
  }

  private async resetAfterReadError(error: unknown): Promise<void> {
    if (!isAttestError(error) || error.code !== "INDEX_REBUILD_REQUIRED") throw error;
    await this.getStore().clear();
    await this.resetRecords();
    this.forget();
  }
}

export async function embedWebPage(
  page: ChatWebPageRecord,
  text: string,
  config: ChatWebEmbedding,
  signal: AbortSignal,
): Promise<EmbeddedChunk[]> {
  const parts = chatWebTextChunks(page, text.slice(0, EMBEDDING_CHAR_LIMIT), config);
  const result: EmbeddedChunk[] = [];
  for (let start = 0; start < parts.length; start += config.batchSize) {
    if (signal.aborted) return [];
    const batch = parts.slice(start, start + config.batchSize);
    const { embeddings } = await config.client.embed({
      model: config.model,
      input: batch.map(textForEmbedding),
      signal,
    });
    const dimensions = result[0]?.embedding.length ?? embeddings[0]?.length ?? 0;
    if (
      dimensions === 0 ||
      embeddings.length !== batch.length ||
      embeddings.some((vector) => vector.length !== dimensions || !vector.every(Number.isFinite))
    ) {
      throw new Error("The chat web page embedder returned invalid vectors.");
    }
    for (const [index, chunk] of batch.entries()) {
      result.push({ ...chunk, embedding: embeddings[index], embeddingModel: config.key });
    }
  }
  return result;
}

/** Resolves the fragment size and overlap of pages, also for a chat without an embedder. */
export function chatWebChunking(config: ChatWebChunking | null): ChatWebChunking {
  const size = config?.chunkSize ?? DEFAULT_CHUNK_LENGTH;
  return {
    chunkSize: Number.isSafeInteger(size) && size > 0 ? size : DEFAULT_CHUNK_LENGTH,
    chunkOverlap: config?.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP,
  };
}

/**
 * Cuts a page text into the fragments that are embedded, searched by words and read, one per start
 * offset in offset order. A fragment may lie inside the one before it, and the text past the
 * embedding limit is cut separately, so earlier fragments match the stored vectors.
 */
export function chatWebTextChunks(
  page: ChatWebPageRecord,
  text: string,
  config: ChatWebChunking | null,
): Array<ExtractedChunk & { offset: number }> {
  const source: WebSourceReference = {
    kind: "web",
    id: page.evidenceId,
    url: page.url,
    title: page.title,
    snippet: page.snippet,
    retrievedAt: page.fetchedAt,
    wasContentFetched: true,
    ...(page.mcp ? { mcp: storedMcpOrigin(page.mcp) } : {}),
  };
  const { chunkSize, chunkOverlap } = chatWebChunking(config);
  const parts = new Map(
    [
      [0, EMBEDDING_CHAR_LIMIT],
      [EMBEDDING_CHAR_LIMIT, text.length],
    ].flatMap(([from, to]) =>
      splitText(text.slice(from, to), chunkSize, from, chunkOverlap, true).map(
        (part) => [part.startOffset, part] as const,
      ),
    ),
  );
  const ordered = [...parts.values()].sort((left, right) => left.startOffset - right.startOffset);
  return ordered.map(({ startOffset, endOffset }) => ({
    id: `${page.evidenceId}#${startOffset}`,
    source,
    text: text.slice(startOffset, endOffset),
    contentHash: page.version,
    offset: startOffset,
  }));
}
