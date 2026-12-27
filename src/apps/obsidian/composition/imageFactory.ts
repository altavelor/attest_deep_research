import {
  createImageFetcher,
  createPdfDocumentFetcher,
  WebImageDownloader,
  WebPdfDocumentSource,
} from "@adapters/web";
import type {
  ImageDownloader,
  ImageNormalizer,
  PageRenderer,
  PdfPageServices,
  PictureLoader,
  PictureServices,
} from "@application/ports";
import { MOBILE_PDF_RESPONSE_BYTES, PDF_RESPONSE_BYTES } from "@core/web";
import { obsidianRequestFetch } from "@apps/obsidian/obsidianFetch";
import { createPdfPageRenderer } from "@apps/obsidian/pdfPageRenderer";
import { CanvasImageNormalizer, createCanvasImageCodec } from "@apps/obsidian/imageCodec";
import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { FileChatFilesLifecycle } from "@adapters/filesystem/FileChatFilesLifecycle";
import { FileChatImageStore } from "@adapters/filesystem/FileChatImageStore";
import { AttachedFilesContextProvider } from "@adapters/obsidian/AttachedFilesContextProvider";
import type { ContextFileProvider, FileSystemPort } from "@application/ports";
import { MAX_DISK_FILE_BYTES, MOBILE_MAX_DISK_FILE_BYTES } from "@core/chat/attachedFile";
import type { CompositionContext } from "./CompositionContext";
import { createDocumentImageResolver, type AttachedDocuments } from "./mediaFactory";
import { createPdfPageServices } from "./pdfPageServices";
import { loadVaultPicture, renderPagePicture } from "./vaultPictureLoader";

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
  attached?: AttachedDocuments,
): PictureLoader {
  const documents = createDocumentImageResolver(ctx, renderer, attached);
  return {
    async load(candidate, options) {
      if (candidate.pageRender) {
        const { url, fileBytes, page } = candidate.pageRender;
        return renderPagePicture(renderer, { kind: "web", url, fileBytes }, page, options?.signal);
      }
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

/** The services of one research run that depend on a document source of the run's own. */
export interface RunPictureOptions {
  picturesAvailable?: true;
  pictureServices?: PictureServices;
  pdfPages?: PdfPageServices;
  pageRenderer?: PageRenderer;
  pdfResponseBytes: number;
}

/**
 * Builds what one run needs to look at pictures and PDF pages: a renderer over a document source
 * that downloads web PDFs for this run alone and frees them when the run ends, and a picture
 * loader that draws page pictures through it. The plugin-wide downloader, normalizer and
 * inspector are shared.
 */
export function createRunPictureOptions(
  ctx: CompositionContext,
  imagesAvailable: boolean,
  attached?: AttachedDocuments,
  copyImages = false,
): RunPictureOptions {
  const pdfResponseBytes = ctx.isMobile === true ? MOBILE_PDF_RESPONSE_BYTES : PDF_RESPONSE_BYTES;
  const shared = ctx.pictures;
  if (!shared) return { pdfResponseBytes };
  const documents = new WebPdfDocumentSource({
    fetcher: createPdfDocumentFetcher(obsidianRequestFetch),
    maxBytes: pdfResponseBytes,
  });
  const renderer = createPdfPageRenderer(ctx, documents);
  const pages = shared.pages ? { renderer, inspector: shared.pages.inspector } : undefined;
  return {
    pdfResponseBytes,
    ...(pages ? { pdfPages: pages, pageRenderer: renderer } : {}),
    ...(imagesAvailable ? { picturesAvailable: true as const } : {}),
    ...(imagesAvailable || copyImages
      ? {
          pictureServices: {
            ...shared,
            loader: createPictureLoader(ctx, shared.downloader, renderer, attached),
            ...(pages ? { pages } : {}),
          },
        }
      : {}),
  };
}

const MOVES_IN_FLIGHT = Symbol.for("attest.chatFileMoves");

/**
 * The stored-file moves in flight, kept on the window: Obsidian does not await unload, so a
 * reload must find the moves the earlier instance of the plugin is still making.
 */
function movesInFlight(): Set<Promise<unknown>> {
  if (typeof window === "undefined") return new Set();
  const host = window as { [MOVES_IN_FLIGHT]?: Set<Promise<unknown>> };
  return (host[MOVES_IN_FLIGHT] ??= new Set<Promise<unknown>>());
}

export interface ChatFileServices {
  images: FileChatImageStore;
  files: FileAttachedFileStore;
  lifecycle: FileChatFilesLifecycle;
}

/**
 * Builds the stores of the pictures and the files chats keep under the plugin's folder, and queues
 * the sweep of what sessions of an earlier load left behind before anything else can reach them.
 */
export function createChatFileServices(
  fileSystem: FileSystemPort,
  isMobile: boolean,
  onWarning: (error: unknown) => void,
): ChatFileServices {
  const images = new FileChatImageStore({ fileSystem, onWarning });
  const files = new FileAttachedFileStore({
    fileSystem,
    maxFileBytes: isMobile ? MOBILE_MAX_DISK_FILE_BYTES : MAX_DISK_FILE_BYTES,
    onWarning,
  });
  const lifecycle = new FileChatFilesLifecycle({ images, files }, movesInFlight());
  void lifecycle.sweepPending().catch(onWarning);
  return { images, files, lifecycle };
}

/** Reads the vault and the files a saved chat keeps as one set of documents. */
export function createAttachedFilesProvider(
  ctx: CompositionContext,
  vault: ContextFileProvider,
  chatId: string | null | undefined,
): AttachedFilesContextProvider | undefined {
  const store = ctx.attachedFiles;
  if (!store || !chatId) return undefined;
  return new AttachedFilesContextProvider({
    vault,
    store,
    getOwner: () => ({ kind: "chat", id: chatId }),
  });
}
