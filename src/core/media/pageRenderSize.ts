import { IMAGE_EXTRACTION_LIMITS } from "./imagePolicy";

/**
 * Returns the scale and pixel size that draw a page with its long edge at `maxEdge`, or undefined
 * when the page has no usable size or the picture would exceed the pixel bound.
 */
export function fitPageToEdge(
  size: { width: number; height: number },
  maxEdge: number,
): { scale: number; width: number; height: number } | undefined {
  const { width: pageWidth, height: pageHeight } = size;
  if (!(pageWidth > 0 && pageHeight > 0) || !Number.isFinite(pageWidth + pageHeight)) {
    return undefined;
  }
  if (!Number.isFinite(maxEdge) || maxEdge < 1) return undefined;
  const scale = maxEdge / Math.max(pageWidth, pageHeight);
  const width = Math.round(pageWidth * scale);
  const height = Math.round(pageHeight * scale);
  if (width < 1 || height < 1 || width * height > IMAGE_EXTRACTION_LIMITS.maxPixels) {
    return undefined;
  }
  return { scale, width, height };
}
