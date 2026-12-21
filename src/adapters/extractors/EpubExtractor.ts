import { Extractor, ExtractorInput } from "@application/ports";
import { ExtractedChunk } from "@core/model";
import {
  createDocumentChunks,
  DEFAULT_CHUNK_OVERLAP,
  DEFAULT_CHUNK_LENGTH,
  DocumentExtractorOptions,
  extractionFailed,
  normalizePath,
  ZipArchive,
} from "./common";
import { epubTextWithAnchors } from "./documentAnchors";

export class EpubExtractor implements Extractor {
  private readonly maxChunkLength: number;
  private readonly chunkOverlap: number;

  constructor(options: DocumentExtractorOptions = {}) {
    this.maxChunkLength = options.maxChunkLength ?? DEFAULT_CHUNK_LENGTH;
    this.chunkOverlap = options.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP;
  }

  supports(path: string): boolean {
    return path.toLowerCase().endsWith(".epub");
  }

  async extract(input: ExtractorInput): Promise<ExtractedChunk[]> {
    if (!this.supports(input.path)) {
      return [];
    }

    try {
      const text = epubTextWithAnchors(ZipArchive.read(input.data)).text;

      if (!text.trim()) {
        throw new Error("EPUB spine text was not found.");
      }

      return createDocumentChunks({
        path: normalizePath(input.path),
        format: "epub",
        text,
        maxChunkLength: this.maxChunkLength,
        chunkOverlap: this.chunkOverlap,
      });
    } catch (error) {
      throw extractionFailed("epub", input.path, error);
    }
  }
}
