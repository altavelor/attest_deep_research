import { toAnswerImage, type ImageCandidate } from "./imageCandidate";
import { validatePublicHttpsUrl } from "./imagePolicy";
import type { ImageDescriptionSource } from "./imageDescriptionTypes";

export interface ImageMention {
  imageId: string;
  description: string;
  descriptionSource: ImageDescriptionSource;
  sourceUrl: string;
  width?: number;
  height?: number;
}

export const MAX_IMAGE_MENTIONS = 8;

export const IMAGE_LISTING_NOTE =
  "Results may list `images`, each with a description and an `imageId` to place in the answer with attest-figure.";

function isPublicSource(sourceUrl: string): boolean {
  if (!/^https?:/i.test(sourceUrl)) return true;
  try {
    const url = new URL(sourceUrl);
    url.protocol = "https:";
    return validatePublicHttpsUrl(url.toString()).ok;
  } catch {
    return false;
  }
}

/**
 * Describes a registered image to the model with the attribution link the answer would show, or
 * returns undefined when the image has no description or its source address is not safe to repeat.
 */
export function toImageMention(
  imageId: string,
  candidate: ImageCandidate,
): ImageMention | undefined {
  const { description, descriptionSource, width, height } = candidate;
  if (!description || !descriptionSource) return undefined;
  const sourceUrl = toAnswerImage(candidate)?.sourceUrl;
  if (!sourceUrl || !isPublicSource(sourceUrl)) return undefined;
  return {
    imageId,
    description,
    descriptionSource,
    sourceUrl,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}
