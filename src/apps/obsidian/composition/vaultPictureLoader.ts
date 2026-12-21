import { TFile } from "obsidian";

import type { DocumentImageResolver, PictureLoadResult } from "@application/ports";
import type { ImageCandidate } from "@core/media";
import {
  IMAGE_EXTRACTION_LIMITS,
  imageFormatFromPath,
  isSafeVaultImagePath,
  isVaultFileFingerprint,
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

/**
 * Reads the bytes of a vault image: a linked file as it is, an embedded image from its document.
 * A path outside the vault and a linked file without a matching fingerprint are refused.
 */
export async function loadVaultPicture(
  ctx: CompositionContext,
  documents: DocumentImageResolver,
  source: NonNullable<ImageCandidate["vaultSource"]>,
): Promise<PictureLoadResult> {
  if (!isSafeVaultImagePath(source.documentPath)) return unavailable();
  if (source.locator === "file")
    return readLinkedFile(ctx, source.documentPath, source.contentHash);
  const resolved = await documents.resolve(source.documentPath, source.locator, source.contentHash);
  return resolved ? { ok: true, bytes: resolved.data, format: resolved.format } : unavailable();
}
