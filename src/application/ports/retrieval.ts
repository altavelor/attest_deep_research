import { PagePassagePosition, RetrievedChunk, SourceReference } from "@core/model";
import { RetrievalOptions } from "@core/retrieval";

export interface IndexCursorPage<T> {
  items: T[];
  nextCursor?: string;

  totalCount?: number;
}

export interface IndexSourceInventoryOptions {
  cursor?: string;
  limit: number;
  kind?: SourceReference["kind"];
  pathPrefix?: string;
  query?: string;
}

export interface IndexSourceInventoryItem {
  sourcePath: string;
  title: string;
  kind: SourceReference["kind"];
  modifiedTime: number;
  indexedAt: string;
  chunkCount: number;
  languages?: string[];

  contentHash?: string;
}

export interface IndexChunkListOptions {
  sourcePath: string;
  cursor?: string;
  limit: number;
  headingPath?: string[];
}

export interface IndexChunkListItem {
  chunkId: string;
  sourcePath: string;
  chunkIndex: number;
  title: string;
  headingPath?: string[];
  textPreview: string;
  charCount: number;
  pdfPage?: number;
  source: SourceReference;
}

export interface IndexChunkReadOptions {
  chunkId: string;
  before: number;
  after: number;
  maxChars: number;
}

export interface PageReadPosition extends PagePassagePosition {
  spans: Array<{ ordinal: number; start: number; end: number }>;
  own?: { offset: number; text: string };
  cursorTag?: string;
}

export interface IndexChunkReadResult {
  chunks: Array<{
    chunkId: string;
    sourcePath: string;
    chunkIndex: number;
    text: string;
    charCount: number;
    truncated: boolean;
    source: SourceReference;
    contentHash?: string;
    lastChunkIndex?: number;
    page?: PageReadPosition;
  }>;
}

export interface IndexSectionReadOptions {
  chunkId: string;
  maxChars: number;
  cursor?: string;
}

export interface IndexSectionReadResult {
  headingPath: string[];
  sourcePath: string;

  chunkStart: number;
  chunkEnd: number;
  chunks: IndexChunkReadResult["chunks"];
  nextCursor?: string;
}

export interface FindInIndexOptions {
  pattern: string;
  mode: "literal" | "regex";
  sourcePath?: string;
  caseSensitive?: boolean;
  cursor?: string;
  limit: number;

  countOnly?: boolean;
  signal?: AbortSignal;
}

export interface FindInIndexMatch {
  id: string;
  chunkId: string;
  sourcePath: string;
  chunkIndex: number;
  start: number;
  end: number;
  match: string;
  context: string;
  source: SourceReference;
  passage?: { offset: number; text: string };
}

export interface IndexSectionOutline {
  headingPath: string[];
  title: string;
  level: number;
  chunkStart: number;
  chunkEnd: number;
  chunkCount: number;
  charCount: number;
  pdfPage?: number;
}

export interface IndexSourceOutline {
  sourcePath: string;
  title: string;
  kind: SourceReference["kind"];
  chunkCount: number;
  charCount: number;
  sections: IndexSectionOutline[];
  omittedSections?: number;
}

export interface IndexSourceSummary extends IndexSourceOutline {
  topics: Array<{ term: string; count: number }>;
}

export interface IndexMetadataSearchOptions {
  sourceKind?: SourceReference["kind"];
  pathPrefix?: string;
  extension?: string;
  title?: string;
  heading?: string;
  indexedAfter?: string;
  language?: string;
  cursor?: string;
  limit: number;

  countOnly?: boolean;
}

export interface KeywordSearchIndexStore {
  searchKeywords(query: string, options: RetrievalOptions): Promise<RetrievedChunk[]>;
}

export interface IndexInventoryStore {
  listIndexSources(
    options: IndexSourceInventoryOptions,
  ): Promise<IndexCursorPage<IndexSourceInventoryItem>>;
  listIndexChunks(options: IndexChunkListOptions): Promise<IndexCursorPage<IndexChunkListItem>>;
  readIndexChunk(options: IndexChunkReadOptions): Promise<IndexChunkReadResult>;
  readIndexSection(options: IndexSectionReadOptions): Promise<IndexSectionReadResult | null>;
  findInIndex(options: FindInIndexOptions): Promise<IndexCursorPage<FindInIndexMatch>>;
  summarizeIndexSource(sourcePath: string, maxSections: number): Promise<IndexSourceSummary | null>;
  getIndexSourceOutline(sourcePath: string): Promise<IndexSourceOutline | null>;
  searchIndexByMetadata(
    options: IndexMetadataSearchOptions,
  ): Promise<IndexCursorPage<IndexSourceInventoryItem>>;
}

export interface Retriever {
  search(query: string, options: RetrievalOptions): Promise<RetrievedChunk[]>;
}
