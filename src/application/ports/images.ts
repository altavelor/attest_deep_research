import type { ImageWireType } from "@core/agent";
import type { AnswerArtifact, AnswerImage, EligibleImageFormat, ImageCandidate } from "@core/media";
import type { FigureRequest } from "@core/research/deepResearch";
import type { WebSourceDescriptor } from "@core/web";
import type { DocumentImageManifestEntry } from "./indexing";

export interface ImageSearchOptions {
  limit?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ImageSearchSource {
  descriptor: WebSourceDescriptor;
  searchImages(query: string, options?: ImageSearchOptions): Promise<ImageCandidate[]>;
}

export interface ImageSearchRegistry {
  enabledImageSources(): ImageSearchSource[];
}

export interface DocumentImageManifestReader {
  listDocumentImages(): Promise<DocumentImageManifestEntry[]>;
}

export interface ToolDocumentImageQuery {
  query: string;
  signal?: AbortSignal;
  readPaths?: readonly string[];
}

export interface DocumentImageQuery extends ToolDocumentImageQuery {
  contextPaths: readonly string[];
}

export type DocumentImageDiscovery = (
  request: DocumentImageQuery,
) => Promise<ImageCandidate[]> | ImageCandidate[];

export interface ResolvedDocumentImage {
  format: EligibleImageFormat;
  data: Uint8Array;
}

export interface DocumentImageResolver {
  resolve(
    documentPath: string,
    locator: string,
    contentHash?: string,
  ): Promise<ResolvedDocumentImage | undefined>;
}

export interface ArtifactSnapshotProvider {
  snapshot(): AnswerArtifact[] | undefined;
}

export interface FigureRegistry extends ArtifactSnapshotProvider {
  figure(request: FigureRequest): AnswerImage | undefined;
}

export type ImageFailureCode =
  | "image-url-not-allowed"
  | "image-download-failed"
  | "image-not-image"
  | "image-too-large"
  | "image-unsupported-format"
  | "image-undecodable";

/** `finalUrl` is the validated first URL; a redirect followed by the transport is not reported. */
export interface DownloadedImage {
  bytes: Uint8Array;
  format: EligibleImageFormat;
  width: number;
  height: number;
  finalUrl: string;
}

export type ImageDownloadResult =
  | { ok: true; image: DownloadedImage }
  | { ok: false; code: ImageFailureCode; message: string; retryable: boolean };

export interface ImageDownloader {
  download(url: string, options?: { signal?: AbortSignal }): Promise<ImageDownloadResult>;
}

export interface PreparedImage {
  mimeType: ImageWireType;
  base64: string;
  width: number;
  height: number;
  byteLength: number;
}

export type ImagePrepareResult =
  { ok: true; image: PreparedImage } | { ok: false; code: ImageFailureCode; message: string };

export interface ImageNormalizer {
  prepare(
    source: { bytes: Uint8Array; format: EligibleImageFormat; width?: number; height?: number },
    options?: { signal?: AbortSignal },
  ): Promise<ImagePrepareResult>;
}
