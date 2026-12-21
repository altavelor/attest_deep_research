import type { ImageCandidate } from "./imageCandidate";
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

/** Describes a registered image to the model, or returns undefined when the image has no description. */
export function toImageMention(
  imageId: string,
  candidate: ImageCandidate,
): ImageMention | undefined {
  const { description, descriptionSource, sourceUrl, width, height } = candidate;
  if (!description || !descriptionSource) return undefined;
  return {
    imageId,
    description,
    descriptionSource,
    sourceUrl,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}
