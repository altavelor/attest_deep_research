import { FETCH_IMAGES_TOOL } from "@core/agent/toolNames";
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
  "Results may list `images`, each with a description and an `imageId` to place in the answer with attest-figure or, when " +
  `${FETCH_IMAGES_TOOL} is available, to look at before describing it.`;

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
 * Returns the attribution link a mention of the image would repeat, or undefined when the image
 * has no description or its source address is not safe to repeat. Needs no handle, so a caller can
 * decide before it registers anything.
 */
export function mentionableSource(candidate: ImageCandidate): string | undefined {
  if (!candidate.description || !candidate.descriptionSource) return undefined;
  const sourceUrl = toAnswerImage(candidate)?.sourceUrl;
  return sourceUrl && isPublicSource(sourceUrl) ? sourceUrl : undefined;
}

/** Describes a registered image to the model, or returns undefined when it cannot be mentioned. */
export function toImageMention(
  imageId: string,
  candidate: ImageCandidate,
): ImageMention | undefined {
  const sourceUrl = mentionableSource(candidate);
  const { description, descriptionSource, width, height } = candidate;
  if (!sourceUrl || !description || !descriptionSource) return undefined;
  return {
    imageId,
    description,
    descriptionSource,
    sourceUrl,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}
