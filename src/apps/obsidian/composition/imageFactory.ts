import { createImageFetcher, WebImageDownloader } from "@adapters/web";
import type {
  ImageDownloader,
  ImageNormalizer,
  PageRenderer,
  PictureLoader,
  PictureServices,
} from "@application/ports";
import { obsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import { CanvasImageNormalizer, createCanvasImageCodec } from "@apps/obsidian/imageCodec";
import type { CompositionContext } from "./CompositionContext";
import { createDocumentImageResolver } from "./mediaFactory";
import { createPdfPageServices } from "./pdfPageServices";
import { loadVaultPicture } from "./vaultPictureLoader";

/** Builds the downloader over the Obsidian transport with one throttle shared by every download. */
export function createImageDownloader(_ctx: CompositionContext): ImageDownloader {
  return new WebImageDownloader({ fetcher: createImageFetcher(obsidianRequestFetch) });
}

export function createImageNormalizer(): ImageNormalizer {
  return new CanvasImageNormalizer(createCanvasImageCodec());
}

/** Reads a vault candidate from the vault and any other candidate through the shared downloader. */
export function createPictureLoader(
  ctx: CompositionContext,
  downloader: ImageDownloader,
  renderer?: PageRenderer,
): PictureLoader {
  const documents = createDocumentImageResolver(ctx, renderer);
  return {
    async load(candidate, options) {
      if (candidate.vaultSource) {
        return loadVaultPicture(ctx, documents, candidate.vaultSource, {
          ...(renderer ? { renderer } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
        });
      }
      const url = candidate.fullUrl ?? candidate.thumbnailUrl;
      if (!url) {
        return {
          ok: false,
          code: "image-url-not-allowed",
          message: "The image has no address to load.",
          retryable: false,
        };
      }
      const downloaded = await downloader.download(url, options);
      if (!downloaded.ok) return downloaded;
      const { bytes, format, width, height } = downloaded.image;
      return { ok: true, bytes, format, width, height };
    },
  };
}

/** Builds the picture services once, so every download of the plugin shares one throttle. */
export function createPictureServices(ctx: CompositionContext): PictureServices {
  const downloader = createImageDownloader(ctx);
  const pages = createPdfPageServices(ctx);
  return {
    downloader,
    normalizer: createImageNormalizer(),
    loader: createPictureLoader(ctx, downloader, pages.renderer),
    pages,
  };
}
