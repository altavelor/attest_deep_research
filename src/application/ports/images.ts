import type { ImageWireType } from "@core/agent";
import type { ChatAttachment } from "@core/chat/chatAttachment";
import type {
  AnswerArtifact,
  AnswerImage,
  EligibleImageFormat,
  ImageCandidate,
  PageFacts,
} from "@core/media";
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
  listDocumentImages(documentPath?: string): Promise<DocumentImageManifestEntry[]>;
}

export type DocumentImageLookup = (documentPath: string) => Promise<ImageCandidate[]>;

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
  /** Registers a picture the user attached and returns its handle, or an empty string. */
  registerAttachment(attachment: ChatAttachment): string;
  /** The web PDF page a handle stands for, or undefined for any other handle. */
  pageRenderCandidate(handle: string): { source: PdfPageSource; page: number } | undefined;
  /** Records the stored picture of a page handle, which `figure` then places. */
  settle(handle: string, chatImage: string): void;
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
  /** `reencode` redraws even a picture that already fits, so its metadata is not passed on. */
  prepare(
    source: { bytes: Uint8Array; format: EligibleImageFormat; width?: number; height?: number },
    options?: { signal?: AbortSignal; reencode?: boolean },
  ): Promise<ImagePrepareResult>;
}

export type PictureLoadResult =
  | { ok: true; bytes: Uint8Array; format: EligibleImageFormat; width?: number; height?: number }
  | { ok: false; code: ImageFailureCode; message: string; retryable: boolean };

/** Reads the bytes of an image candidate; an abort through `signal` is thrown, not returned. */
export interface PictureLoader {
  load(candidate: ImageCandidate, options?: { signal?: AbortSignal }): Promise<PictureLoadResult>;
}

export type PdfPageSource =
  | { kind: "vault"; path: string; contentHash?: string }
  | { kind: "web"; url: string; fileBytes: number };

export type PageRenderResult =
  | { ok: true; bytes: Uint8Array; format: "jpeg" | "png"; width: number; height: number }
  | {
      ok: false;
      code: "page-render-failed" | "page-out-of-range" | "document-changed";
      message: string;
    };

/** Draws one page of a PDF as a picture; a cancelled render is a failure, not a throw. */
export interface PageRenderer {
  render(
    source: PdfPageSource,
    page: number,
    options?: { maxEdge?: number; signal?: AbortSignal },
  ): Promise<PageRenderResult>;
  /** Drops the rendered pages a run kept, once the run is over. */
  release?(): void;
}

export type PdfDocumentResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: "document-changed" | "document-unavailable"; message: string };

/** Supplies the bytes of a PDF that is not in the vault; a source holds at most a few documents. */
export interface PdfDocumentSource {
  load(source: PdfPageSource, options?: { signal?: AbortSignal }): Promise<PdfDocumentResult>;
  dispose(): void;
}

/** `contentHash` is the fingerprint the pages were read at, which a render of them must match. */
export interface PdfPageInspector {
  inspect(
    path: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ pages: number; facts: PageFacts[]; contentHash?: string } | undefined>;
}

export interface PdfPageServices {
  renderer: PageRenderer;
  inspector: PdfPageInspector;
}

export interface PictureServices {
  loader: PictureLoader;
  normalizer: ImageNormalizer;
  downloader: ImageDownloader;
  pages?: PdfPageServices;
}
