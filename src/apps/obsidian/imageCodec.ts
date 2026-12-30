import type { ImageNormalizer, ImagePrepareResult } from "@application/ports";
import type { ImageWireType } from "@core/agent";
import type { EligibleImageFormat } from "@core/media";
import {
  mimeTypeForFormat,
  planImagePreparation,
  readImageDimensions,
  sniffImageFormat,
  WIRE_IMAGE_MAX_BYTES,
} from "@core/media";

export interface ImageCodec {
  decode(
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<{
    width: number;
    height: number;
    draw(width: number, height: number): Promise<unknown>;
    close?(): void;
  }>;
  encode(drawn: unknown, mimeType: ImageWireType, quality: number): Promise<Uint8Array>;
  release?(drawn: unknown): void;
}

const FIRST_PASS_QUALITY = 0.85;
const SECOND_PASS_QUALITY = 0.7;
const BASE64_CHUNK = 0x8000;

export type Surface = OffscreenCanvas | HTMLCanvasElement;

export function createSurface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = activeDocument.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function contextOf(
  surface: Surface,
): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
  const context = surface.getContext("2d");
  if (!context) throw new Error("A 2D canvas context is unavailable.");
  return context as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
}

export async function surfaceBlob(
  surface: Surface,
  mimeType: string,
  quality: number,
): Promise<Blob> {
  if (typeof OffscreenCanvas !== "undefined" && surface instanceof OffscreenCanvas) {
    return surface.convertToBlob({ type: mimeType, quality });
  }
  const canvas = surface as HTMLCanvasElement;
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The canvas produced no image."))),
      mimeType,
      quality,
    );
  });
}

export function shrinkSurface(surface: Surface): void {
  surface.width = 0;
  surface.height = 0;
}

/**
 * Decodes with `createImageBitmap` and redraws on a canvas capped to the
 * requested size, closing the bitmap once drawn or on request. JPEG output is
 * composited on white so transparent pixels do not turn black, and canvases are
 * shrunk once they are no longer needed.
 */
export function createCanvasImageCodec(): ImageCodec {
  return {
    async decode(bytes, mimeType) {
      const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mimeType }));
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        bitmap.close();
      };
      return {
        width: bitmap.width,
        height: bitmap.height,
        async draw(width, height) {
          try {
            const surface = createSurface(width, height);
            contextOf(surface).drawImage(bitmap, 0, 0, width, height);
            return surface;
          } finally {
            close();
          }
        },
        close,
      };
    },
    async encode(drawn, mimeType, quality) {
      const source = drawn as Surface;
      let surface = source;
      if (mimeType === "image/jpeg") {
        surface = createSurface(source.width, source.height);
        const context = contextOf(surface);
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, source.width, source.height);
        context.drawImage(source, 0, 0);
      }
      try {
        const blob = await surfaceBlob(surface, mimeType, quality);
        if (blob.type !== mimeType) throw new Error("The canvas could not encode this format.");
        return new Uint8Array(await blob.arrayBuffer());
      } finally {
        if (surface !== source) shrinkSurface(surface);
      }
    },
    release(drawn) {
      shrinkSurface(drawn as Surface);
    },
  };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  }
  return btoa(binary);
}

function refusal(
  code: "image-too-large" | "image-undecodable" | "image-unsupported-format",
  message: string,
): ImagePrepareResult {
  return { ok: false, code, message };
}

/**
 * Makes an image fit what providers accept: unless asked to re-encode it keeps a small
 * JPEG, PNG or WebP untouched, and otherwise decodes, scales and re-encodes through a
 * codec. The result is base64 for a chat image part.
 */
export class CanvasImageNormalizer implements ImageNormalizer {
  constructor(private readonly codec: ImageCodec) {}

  async prepare(
    source: { bytes: Uint8Array; format: EligibleImageFormat; width?: number; height?: number },
    options?: { signal?: AbortSignal; reencode?: boolean },
  ): Promise<ImagePrepareResult> {
    options?.signal?.throwIfAborted();
    if (sniffImageFormat(source.bytes) !== source.format) {
      return refusal("image-unsupported-format", "The image bytes do not match the stated format.");
    }
    const hint =
      source.width && source.height ? { width: source.width, height: source.height } : undefined;
    const header = readImageDimensions(source.bytes, source.format) ?? hint;
    if (!header) return refusal("image-undecodable", "The image header does not state a size.");

    const byteLength = source.bytes.byteLength;
    const plan = planImagePreparation({ format: source.format, ...header, byteLength });
    if ("reject" in plan) return refusal(plan.reject, "The image has more pixels than allowed.");
    if (plan.action === "keep" && !options?.reencode) {
      return {
        ok: true,
        image: { mimeType: plan.mimeType, base64: toBase64(source.bytes), byteLength, ...header },
      };
    }

    let decoded: Awaited<ReturnType<ImageCodec["decode"]>> | undefined;
    let drawn: unknown;
    try {
      decoded = await this.codec.decode(source.bytes, mimeTypeForFormat(source.format));
      const actual = planImagePreparation({
        format: source.format,
        width: decoded.width,
        height: decoded.height,
        byteLength,
      });
      if ("reject" in actual)
        return refusal(actual.reject, "The image has more pixels than allowed.");
      options?.signal?.throwIfAborted();
      drawn = await decoded.draw(actual.width, actual.height);
      options?.signal?.throwIfAborted();

      let mimeType: ImageWireType = plan.mimeType === "image/webp" ? "image/png" : plan.mimeType;
      let encoded = await this.codec.encode(drawn, mimeType, FIRST_PASS_QUALITY);
      if (encoded.byteLength > WIRE_IMAGE_MAX_BYTES) {
        mimeType = "image/jpeg";
        encoded = await this.codec.encode(drawn, mimeType, SECOND_PASS_QUALITY);
        if (encoded.byteLength > WIRE_IMAGE_MAX_BYTES) {
          return refusal("image-too-large", "The image is too large even after compression.");
        }
      }
      return {
        ok: true,
        image: {
          mimeType,
          base64: toBase64(encoded),
          width: actual.width,
          height: actual.height,
          byteLength: encoded.byteLength,
        },
      };
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      return refusal("image-undecodable", "The image could not be decoded.");
    } finally {
      decoded?.close?.();
      if (drawn !== undefined) this.codec.release?.(drawn);
    }
  }
}
