import type { ImageDownloader, ImageDownloadResult, ImageFailureCode } from "@application/ports";
import {
  IMAGE_EXTRACTION_LIMITS,
  imageFormatFromMimeType,
  readImageDimensions,
  sniffImageFormat,
} from "@core/media";
import type { WebPageFetcher } from "../WebPageFetcher";

export interface WebImageDownloaderOptions {
  fetcher: WebPageFetcher;
  maxBytes?: number;
}

function failure(code: ImageFailureCode, message: string, retryable = false): ImageDownloadResult {
  return { ok: false, code, message, retryable };
}

function isImageContentType(contentType: string): boolean {
  return imageFormatFromMimeType(contentType) !== undefined;
}

/**
 * Downloads one image from a public address through the shared page fetcher.
 * The body is accepted only when its leading bytes match the declared type and
 * its header size is within the pixel limit; nothing is decoded or stored.
 */
export class WebImageDownloader implements ImageDownloader {
  private readonly fetcher: WebPageFetcher;
  private readonly maxBytes: number;

  constructor(options: WebImageDownloaderOptions) {
    this.fetcher = options.fetcher;
    this.maxBytes = options.maxBytes ?? IMAGE_EXTRACTION_LIMITS.maxEncodedBytes;
  }

  async download(url: string, options?: { signal?: AbortSignal }): Promise<ImageDownloadResult> {
    options?.signal?.throwIfAborted();
    const raw = await this.fetcher.fetch(
      url,
      { maxResponseBytes: this.maxBytes, signal: options?.signal },
      isImageContentType,
    );
    if (!raw.ok) {
      options?.signal?.throwIfAborted();
      return this.mapFailure(raw.result.error.code, raw.result.error.details);
    }

    const declared = imageFormatFromMimeType(raw.contentType);
    if (!declared || sniffImageFormat(raw.bytes) !== declared) {
      return failure("image-not-image", "The response is not the image its content type declares.");
    }
    const dimensions = readImageDimensions(raw.bytes, declared);
    if (!dimensions || dimensions.width < 1 || dimensions.height < 1) {
      return failure("image-undecodable", "The image header does not state a readable size.");
    }
    if (dimensions.width * dimensions.height > IMAGE_EXTRACTION_LIMITS.maxPixels) {
      return failure("image-too-large", "The image has more pixels than the limit allows.");
    }
    return {
      ok: true,
      image: {
        bytes: raw.bytes,
        format: declared,
        width: dimensions.width,
        height: dimensions.height,
        finalUrl: raw.finalUrl,
      },
    };
  }

  private mapFailure(
    code: string,
    details: Record<string, unknown> | undefined,
  ): ImageDownloadResult {
    switch (code) {
      case "unsafe-web-url":
        return failure("image-url-not-allowed", "The image URL is not allowed.");
      case "web-fetch-content-type":
        return typeof details?.contentType === "string" && details.contentType.startsWith("image/")
          ? failure("image-unsupported-format", "The image format is not supported.")
          : failure("image-not-image", "The response is not an image.");
      case "web-fetch-response-too-large":
        return failure("image-too-large", "The image is larger than the size limit.");
      case "web-fetch-timeout":
        return failure("image-download-failed", "The image download timed out.", true);
      case "web-fetch-http": {
        const status = typeof details?.status === "number" ? details.status : 0;
        return failure(
          "image-download-failed",
          `The image server answered HTTP ${status}.`,
          status === 429 || status >= 500,
        );
      }
      default:
        return failure("image-download-failed", "The image could not be downloaded.");
    }
  }
}
