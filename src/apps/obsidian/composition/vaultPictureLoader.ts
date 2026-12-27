import { TFile } from "obsidian";

import type {
  DocumentImageResolver,
  PageRenderer,
  PdfPageSource,
  PictureLoadResult,
} from "@application/ports";
import type { ImageCandidate } from "@core/media";
import {
  IMAGE_EXTRACTION_LIMITS,
  imageFormatFromPath,
  isSafeVaultImagePath,
  isVaultFileFingerprint,
  parsePageRenderLocator,
  vaultFileFingerprint,
} from "@core/media";
import type { CompositionContext } from "./CompositionContext";

function unavailable(): PictureLoadResult {
  return {
    ok: false,
    code: "image-download-failed",
    message: "The image is no longer available in the vault.",
    retryable: false,
  };
}

async function readLinkedFile(
  ctx: CompositionContext,
  path: string,
  contentHash: string | undefined,
): Promise<PictureLoadResult> {
  const file = ctx.app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return unavailable();
  if (
    !isVaultFileFingerprint(contentHash) ||
    contentHash !== vaultFileFingerprint(file.stat.size, file.stat.mtime)
  ) {
    return unavailable();
  }
  const format = imageFormatFromPath(file.path);
  if (!format) {
    return {
      ok: false,
      code: "image-unsupported-format",
      message: "The file is not an image format the model can view.",
      retryable: false,
    };
  }
  if (file.stat.size > IMAGE_EXTRACTION_LIMITS.maxTotalEncodedBytes) {
    return {
      ok: false,
      code: "image-too-large",
      message: "The image file is larger than the plugin reads.",
      retryable: false,
    };
  }
  try {
    return { ok: true, bytes: new Uint8Array(await ctx.app.vault.readBinary(file)), format };
  } catch {
    return unavailable();
  }
}

/** Draws one page of a PDF as a picture; a failure to draw is retryable unless the file changed. */
export async function renderPagePicture(
  renderer: PageRenderer | undefined,
  source: PdfPageSource,
  page: number,
  signal: AbortSignal | undefined,
): Promise<PictureLoadResult> {
  if (!renderer) return unavailable();
  const rendered = await renderer.render(source, page, { signal });
  if (signal?.aborted) throw signal.reason;
  if (rendered.ok) {
    const { bytes, format, width, height } = rendered;
    return { ok: true, bytes, format, width, height };
  }
  return {
    ok: false,
    code: "image-download-failed",
    message: rendered.message,
    retryable: rendered.code === "page-render-failed",
  };
}

/**
 * Reads the bytes of a vault image: a linked file as it is, a rendered PDF page through the page
 * renderer, an embedded image from its document. A path outside the vault and a linked file or
 * page without a matching fingerprint are refused.
 */
export async function loadVaultPicture(
  ctx: CompositionContext,
  documents: DocumentImageResolver,
  source: NonNullable<ImageCandidate["vaultSource"]>,
  options: { renderer?: PageRenderer; signal?: AbortSignal } = {},
): Promise<PictureLoadResult> {
  if (!isSafeVaultImagePath(source.documentPath)) return unavailable();
  const page = parsePageRenderLocator(source.locator);
  if (page !== undefined) {
    const { documentPath: path, contentHash } = source;
    return renderPagePicture(
      options.renderer,
      { kind: "vault", path, ...(contentHash ? { contentHash } : {}) },
      page,
      options.signal,
    );
  }
  if (source.locator === "file")
    return readLinkedFile(ctx, source.documentPath, source.contentHash);
  const resolved = await documents.resolve(source.documentPath, source.locator, source.contentHash);
  return resolved ? { ok: true, bytes: resolved.data, format: resolved.format } : unavailable();
}
