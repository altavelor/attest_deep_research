import { splitText } from "@adapters/extractors";
import {
  FileVectorIndexStore,
  isFileVectorManifest,
  measureFolderSize,
  readJsonIndexFile,
  textForEmbedding,
  type FileVectorManifest,
} from "@adapters/indexing";
import type { FileSystemPort, IndexStoreMetadata } from "@application/ports";
import type { EmbeddingProviderClient } from "@core/agent/protocol";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { isAttestError } from "@core/errors";
import type { EmbeddedChunk, ExtractedChunk, WebSourceReference } from "@core/model";

const EMBEDDING_CHAR_LIMIT = 200_000;
const PROFILE_ID = "chat-web";
const SHARD_COUNT = 4;

export interface ChatWebEmbedding {
  client: EmbeddingProviderClient;
  model: string;
  chunkSize: number;
  chunkOverlap: number;
  batchSize: number;
}

export class ChatWebPageVectors {
  private store: FileVectorIndexStore | undefined;
  private metadata: IndexStoreMetadata | undefined;
  private needsReset = false;

  constructor(
    private readonly fileSystem: FileSystemPort,
    private readonly folder: string,
    private readonly now: () => Date,
    private readonly resetRecords: () => Promise<void>,
  ) {}

  async existing(model: string): Promise<FileVectorIndexStore | undefined> {
    if (this.needsReset) await this.reset();
    if (this.metadata?.embeddingModel === model) return this.getStore();
    try {
      const store = this.getStore();
      const manifest = await readJsonIndexFile<FileVectorManifest | null>(
        this.fileSystem,
        store.pathFor("manifest.json"),
        (value): value is FileVectorManifest | null => isFileVectorManifest(value),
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
      if (!isAttestError(error) || error.code !== "INDEX_REBUILD_REQUIRED") throw error;
      await this.reset();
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
      if (!isAttestError(error) || error.code !== "INDEX_REBUILD_REQUIRED") {
        this.discard();
        throw error;
      }
      await this.reset();
      try {
        await this.initialize(metadata);
      } catch (error) {
        this.discard();
        throw error;
      }
    }
    const writer = await this.getStore().beginWrite();
    try {
      await writer.deleteBySourcePath(page.url, page.evidenceId);
      await writer.upsert(chunks);
      await writer.commit();
    } catch (error) {
      writer.rollback();
      this.discard();
      throw error;
    }
  }

  async remove(page: ChatWebPageRecord): Promise<void> {
    if (this.needsReset) await this.reset();
    try {
      const store = this.getStore();
      await store.deleteBySourcePath(page.url, page.evidenceId);
      if ((await store.loadSourceSnapshots()).length === 0) {
        await store.clear();
        this.forget();
      }
    } catch (error) {
      this.discard();
      if (!isAttestError(error) || error.code !== "INDEX_REBUILD_REQUIRED") throw error;
      await this.reset();
    }
  }

  async size(): Promise<number> {
    if (!(await this.fileSystem.exists(this.folder))) return 0;
    const size = await measureFolderSize(this.fileSystem, this.folder);
    if (size === null) throw new Error("The chat web vector folder could not be measured.");
    return size;
  }

  forget(): void {
    this.store = undefined;
    this.metadata = undefined;
    this.needsReset = false;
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
      now: this.now,
    }));
  }

  private discard(): void {
    this.store = undefined;
    this.metadata = undefined;
    this.needsReset = true;
  }

  private async reset(): Promise<void> {
    this.discard();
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
  const source: WebSourceReference = {
    kind: "web",
    id: page.evidenceId,
    url: page.url,
    title: page.title,
    snippet: page.snippet,
    retrievedAt: page.fetchedAt,
    wasContentFetched: true,
  };
  const head = text.slice(0, EMBEDDING_CHAR_LIMIT);
  const chunks = splitText(head, config.chunkSize, 0, config.chunkOverlap, true).map(
    ({ startOffset, endOffset }): ExtractedChunk => ({
      id: `${page.evidenceId}#${startOffset}`,
      source,
      text: head.slice(startOffset, endOffset),
      contentHash: page.version,
    }),
  );
  const result: EmbeddedChunk[] = [];
  for (let start = 0; start < chunks.length; start += config.batchSize) {
    if (signal.aborted) return [];
    const batch = chunks.slice(start, start + config.batchSize);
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
      result.push({ ...chunk, embedding: embeddings[index], embeddingModel: config.model });
    }
  }
  return result;
}
