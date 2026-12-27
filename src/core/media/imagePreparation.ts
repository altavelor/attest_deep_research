import type { ImageWireType } from "@core/agent";
import { IMAGE_EXTRACTION_LIMITS } from "./imagePolicy";
import type { EligibleImageFormat } from "./imagePolicy";

export const WIRE_IMAGE_MAX_EDGE = 1600;

export const WIRE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

export interface PreparationPlan {
  action: "keep" | "reencode";
  mimeType: ImageWireType;
  width: number;
  height: number;
}

const WIRE_FORMATS: ReadonlySet<EligibleImageFormat> = new Set(["png", "jpeg", "webp"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);
const MAX_FTYP_BYTES = 64;

function startsWith(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

/** Names the image container from its leading bytes, never from a header or a file name. */
export function sniffImageFormat(bytes: Uint8Array): EligibleImageFormat | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && startsWith(bytes, 1, "PNG\r\n\x1a\n")) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (startsWith(bytes, 0, "GIF87a") || startsWith(bytes, 0, "GIF89a")) return "gif";
  if (startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP")) return "webp";
  if (startsWith(bytes, 4, "ftyp") && hasAvifBrand(bytes)) return "avif";
  return undefined;
}

function hasAvifBrand(bytes: Uint8Array): boolean {
  const size = (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
  const end = Math.min(bytes.length, size >= 16 ? Math.min(size, MAX_FTYP_BYTES) : 16);
  for (let offset = 8; offset + 4 <= end; offset += 4) {
    if (offset === 12) continue;
    const brand = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    );
    if (AVIF_BRANDS.has(brand)) return true;
  }
  return false;
}

/**
 * Decides whether a decoded-size-known image goes to a model as it is or is
 * re-encoded: only JPEG, PNG and WebP within the byte and edge limits are kept.
 * Larger images are scaled to the edge limit and a source over the pixel limit
 * is rejected before any decoding.
 */
export function planImagePreparation(source: {
  format: EligibleImageFormat;
  width: number;
  height: number;
  byteLength: number;
}): PreparationPlan | { reject: "image-too-large" } {
  const { format, width, height } = source;
  if (width * height > IMAGE_EXTRACTION_LIMITS.maxPixels) return { reject: "image-too-large" };

  const longEdge = Math.max(width, height);
  if (
    WIRE_FORMATS.has(format) &&
    source.byteLength <= WIRE_IMAGE_MAX_BYTES &&
    longEdge <= WIRE_IMAGE_MAX_EDGE
  ) {
    return { action: "keep", mimeType: `image/${format}` as ImageWireType, width, height };
  }

  const scale = Math.min(1, WIRE_IMAGE_MAX_EDGE / longEdge);
  return {
    action: "reencode",
    mimeType: format === "png" || format === "gif" ? "image/png" : "image/jpeg",
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
