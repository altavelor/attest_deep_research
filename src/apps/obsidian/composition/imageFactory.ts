import { createImageFetcher, WebImageDownloader } from "@adapters/web";
import type { ImageDownloader, ImageNormalizer } from "@application/ports";
import { obsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import { CanvasImageNormalizer, createCanvasImageCodec } from "@apps/obsidian/imageCodec";
import type { CompositionContext } from "./CompositionContext";

/** Builds the downloader over the Obsidian transport with one throttle shared by every download. */
export function createImageDownloader(_ctx: CompositionContext): ImageDownloader {
  return new WebImageDownloader({ fetcher: createImageFetcher(obsidianRequestFetch) });
}

export function createImageNormalizer(): ImageNormalizer {
  return new CanvasImageNormalizer(createCanvasImageCodec());
}
