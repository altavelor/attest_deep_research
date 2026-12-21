export interface ImageCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_CROP_SIDE = 0.05;

/**
 * A crop is a region of the whole picture in fractions from 0 to 1: it must lie inside the
 * picture and each side must reach `MIN_CROP_SIDE`.
 */
export function isImageCrop(value: unknown): value is ImageCrop {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every((side) => typeof side === "number" && Number.isFinite(side))) {
    return false;
  }
  const [left, top, across, down] = [x, y, width, height] as number[];
  return (
    left >= 0 &&
    top >= 0 &&
    across >= MIN_CROP_SIDE &&
    down >= MIN_CROP_SIDE &&
    left + across <= 1 &&
    top + down <= 1
  );
}
