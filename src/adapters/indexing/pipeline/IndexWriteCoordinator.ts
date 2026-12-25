import type {
  DocumentImageManifestEntry,
  DocumentImageManifestScope,
  IndexFailedSourceSnapshot,
  IndexStore,
  IndexStoreWriteSession,
  SourceSnapshotIndexStore,
} from "@application/ports";
import type { ExtractedChunk } from "@core/model";
import { updateSnapshot } from "./changeDetection";
import type { FileSnapshot } from "./changeDetection";
import { EmbeddingBatcher } from "./EmbeddingBatcher";
import { IndexingProgressState } from "../controller/IndexingProgressState";
import type { IndexingLogger, PendingIndexedFile } from "../types";

export class IndexWriteCoordinator {
  private readonly indexStore: IndexStore;
  private readonly snapshots: Map<string, FileSnapshot>;
  private readonly embeddingBatcher: EmbeddingBatcher;
  private readonly progress: IndexingProgressState;
  private readonly logger?: IndexingLogger;
  private snapshotsLoaded = false;
  private writer: IndexStoreWriteSession | undefined;
  private imageManifest: DocumentImageManifestEntry[] | undefined;
  private imageManifestMode: "replace" | "merge" = "merge";
  private readonly imageDocumentPaths = new Set<string>();

  constructor(options: {
    indexStore: IndexStore;
    snapshots: Map<string, FileSnapshot>;
    embeddingBatcher: EmbeddingBatcher;
    progress: IndexingProgressState;
    logger?: IndexingLogger;
  }) {
    this.indexStore = options.indexStore;
    this.snapshots = options.snapshots;
    this.embeddingBatcher = options.embeddingBatcher;
    this.progress = options.progress;
    this.logger = options.logger;
  }

  async clear(): Promise<void> {
    await this.indexStore.clear();
    this.snapshots.clear();
    this.snapshotsLoaded = false;
  }

  async begin(): Promise<void> {
    this.writer = undefined;
    this.imageManifest = undefined;
    this.imageDocumentPaths.clear();
  }

  /**
   * Starts collecting document-image rows. A full rebuild replaces the stored
   * manifest; an incremental run merges the rows of the documents it touched.
   */
  beginImageManifest(mode: "replace" | "merge"): void {
    this.imageManifest = [];
    this.imageManifestMode = mode;
    this.imageDocumentPaths.clear();
  }

  /**
   * Treats the collected rows as the complete manifest of the index. A run that
   * covered every file of an index with no prior content leaves nothing to
   * merge into, so its rows replace the manifest outright.
   */
  promoteImageManifestToReplace(): void {
    if (this.imageManifest === undefined) return;
    this.imageManifestMode = "replace";
  }

  /** Drops a manifest that would be incomplete, so no version is persisted. */
  discardImageManifest(): void {
    this.imageManifest = undefined;
    this.imageDocumentPaths.clear();
  }

  /**
   * Records the rows of one document. An empty list still marks the document as
   * touched, so its stale rows are dropped when the manifest is merged.
   */
  recordDocumentImages(documentPath: string, entries: readonly DocumentImageManifestEntry[]): void {
    if (this.imageManifest === undefined) return;
    this.imageDocumentPaths.add(documentPath);
    for (const entry of entries) this.imageManifest.push(entry);
  }

  /**
   * Commits the run and reports whether the image manifest was persisted. Only
   * a full rebuild against a store that supports the manifest writes one, and
   * only that may advance the persisted index version.
   */
  async commit(): Promise<boolean> {
    let rebuiltManifest = false;
    if (this.imageManifest !== undefined && this.hasImageRowsToWrite()) {
      const writer = await this.openWriterForManifest();
      if (writer?.recordDocumentImages) {
        await writer.recordDocumentImages(this.imageManifest, this.imageManifestScope());
        rebuiltManifest = this.imageManifestMode === "replace";
      }
    }
    await this.writer?.commit();
    this.writer = undefined;
    this.imageManifest = undefined;
    this.imageDocumentPaths.clear();
    return rebuiltManifest;
  }

  private hasImageRowsToWrite(): boolean {
    return this.imageManifestMode === "replace" || this.imageDocumentPaths.size > 0;
  }

  private imageManifestScope(): DocumentImageManifestScope {
    return this.imageManifestMode === "replace"
      ? { mode: "replace" }
      : { mode: "merge", documentPaths: [...this.imageDocumentPaths] };
  }

  rollback(): void {
    this.writer?.rollback();
    this.writer = undefined;
    this.snapshots.clear();
    this.snapshotsLoaded = false;
    this.imageManifest = undefined;
    this.imageDocumentPaths.clear();
  }

  async loadPersistedSnapshots(): Promise<void> {
    if (this.snapshotsLoaded || !isSourceSnapshotIndexStore(this.indexStore)) {
      this.snapshotsLoaded = true;
      return;
    }

    const snapshots = await this.indexStore.loadSourceSnapshots();
    for (const snapshot of snapshots) {
      this.snapshots.set(snapshot.sourcePath, {
        modifiedTime: snapshot.modifiedTime,
        contentHash: snapshot.contentHash,
      });
    }
    this.snapshotsLoaded = true;
  }

  async flushPending(input: {
    chunks: ExtractedChunk[];
    indexedFiles: PendingIndexedFile[];
  }): Promise<void> {
    const startedAt = Date.now();
    if (input.chunks.length === 0 && input.indexedFiles.length === 0) {
      return;
    }

    const sourcePathsToReplace = input.indexedFiles.map((file) => file.path);
    const embeddedChunks =
      input.chunks.length > 0
        ? await this.embeddingBatcher.embedAndStoreChunks({
            chunks: input.chunks,
            sourcePathsToReplace,
            getWriter: () => this.getWriter(),
          })
        : [];

    if (input.chunks.length === 0) {
      for (const sourcePath of sourcePathsToReplace) {
        await this.indexStore.deleteBySourcePath(sourcePath);
      }
    }

    for (const file of input.indexedFiles) {
      updateSnapshot(this.snapshots, file);
      if (file.chunkCount > 0) {
        this.logger?.logIndexingFile({
          path: file.path,
          outcome: "indexed",
          reason: "indexed",
          modifiedTime: file.modifiedTime,
          contentHash: file.contentHash,
          chunkCount: file.chunkCount,
        });
      }
    }
    await this.persistSourceSnapshots(input.indexedFiles);

    input.chunks.length = 0;
    input.indexedFiles.length = 0;
    this.progress.addEmbeddedChunks(embeddedChunks.length);
    this.logger?.logIndexingPerformance?.({
      phase: "writing",
      durationMs: Date.now() - startedAt,
      chunkCount: embeddedChunks.length,
    });
  }

  async persistFailedSourceSnapshots(snapshots: IndexFailedSourceSnapshot[]): Promise<void> {
    if (
      !isSourceSnapshotIndexStore(this.indexStore) ||
      !this.indexStore.recordFailedSourceSnapshots
    ) {
      return;
    }

    const writer = this.writer;
    if (writer?.recordFailedSourceSnapshots) {
      await writer.recordFailedSourceSnapshots(snapshots);
    } else {
      await this.indexStore.recordFailedSourceSnapshots(snapshots);
    }
  }

  /**
   * A run that embedded nothing never initialized the store, so opening a write
   * session for the manifest alone would fail. The manifest is then simply not
   * written and the profile keeps its previous index version.
   */
  private async openWriterForManifest(): Promise<IndexStoreWriteSession | undefined> {
    try {
      return await this.getWriter();
    } catch {
      return undefined;
    }
  }

  private async getWriter(): Promise<IndexStoreWriteSession | undefined> {
    if (!supportsWriteSession(this.indexStore)) {
      return undefined;
    }

    this.writer ??= await this.indexStore.beginWrite();
    return this.writer;
  }

  private async persistSourceSnapshots(indexedFiles: PendingIndexedFile[]): Promise<void> {
    if (!isSourceSnapshotIndexStore(this.indexStore) || indexedFiles.length === 0) {
      return;
    }

    const snapshots = indexedFiles.map((file) => ({
      sourcePath: file.path,
      modifiedTime: file.modifiedTime,
      contentHash: file.contentHash,
      languages: file.languages,
    }));

    if (this.writer?.updateSourceSnapshots) {
      await this.writer.updateSourceSnapshots(snapshots);
    } else {
      await this.indexStore.updateSourceSnapshots(snapshots);
    }
  }
}

function supportsWriteSession(
  store: IndexStore,
): store is IndexStore & { beginWrite(): Promise<IndexStoreWriteSession> } {
  return typeof store.beginWrite === "function";
}

function isSourceSnapshotIndexStore(
  indexStore: IndexStore,
): indexStore is IndexStore & SourceSnapshotIndexStore {
  return (
    "loadSourceSnapshots" in indexStore &&
    typeof indexStore.loadSourceSnapshots === "function" &&
    "updateSourceSnapshots" in indexStore &&
    typeof indexStore.updateSourceSnapshots === "function"
  );
}
