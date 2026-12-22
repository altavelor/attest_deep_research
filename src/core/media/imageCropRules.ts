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

export const MAX_CHAT_IMAGE_ID_CHARS = 64;

const CHAT_IMAGE_ID = /^[A-Za-z0-9_-]+$/;

/** Tells whether a value can name a stored chat picture: a short run of letters, digits, `_` and `-`. */
export function isChatImageId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_CHAT_IMAGE_ID_CHARS &&
    CHAT_IMAGE_ID.test(value)
  );
}

/** The source of a picture the user attached, which has no web page or vault file to link. */
export const ATTACHMENT_SOURCE_URL = "attachment";
