import {
  imagesInRange,
  MAX_IMAGE_MENTIONS,
  toImageMention,
  type ImageCandidate,
  type ImageMention,
  type ImageRange,
} from "@core/media";
import type { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";

/**
 * Registers the described images of a range of a page, or of the whole page without a range, and
 * returns what the model needs to pick one: a handle and a description. Only the images returned
 * are registered, so a page with hundreds of images does not crowd out the handles of the run.
 */
export function mentionImages(
  artifacts: Pick<AnswerArtifactRegistry, "register"> | undefined,
  candidates: readonly ImageCandidate[],
  range: ImageRange | undefined,
  limit: number = MAX_IMAGE_MENTIONS,
): ImageMention[] {
  if (!artifacts) return [];
  const mentions: ImageMention[] = [];
  for (const candidate of range ? imagesInRange(candidates, range) : candidates) {
    if (mentions.length >= limit) break;
    if (!candidate.description) continue;
    const [entry] = artifacts.register([candidate]);
    const mention = entry && toImageMention(entry.handle, entry.candidate);
    if (mention) mentions.push(mention);
  }
  return mentions;
}
