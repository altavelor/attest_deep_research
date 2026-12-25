import { MAX_IMAGE_MENTIONS, type ImageMention } from "@core/media";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import { mentionImages } from "../media/mentionImages";
import type { PageSearchDeps } from "./recordPagePassages";

export interface PassageSpan {
  evidenceId: string;
  offset: number;
  length: number;
}

async function storedRecord(
  webPages: PageSearchDeps["webPages"],
  evidenceId: string,
): Promise<ChatWebPageRecord | undefined> {
  try {
    return await webPages.get(evidenceId);
  } catch {
    return undefined;
  }
}

/**
 * Lists the described images that sit inside the passages a tool returns, passages in order,
 * each image once and at most eight in all. A page without a stored record or images adds nothing.
 */
export async function imagesOfPassages(
  deps: Pick<PageSearchDeps, "webPages" | "artifacts">,
  passages: readonly PassageSpan[],
): Promise<ImageMention[]> {
  const mentions: ImageMention[] = [];
  if (!deps.artifacts) return mentions;
  const records = new Map<string, Promise<ChatWebPageRecord | undefined>>();
  for (const { evidenceId, offset, length } of passages) {
    if (mentions.length >= MAX_IMAGE_MENTIONS) break;
    if (!records.has(evidenceId)) {
      records.set(evidenceId, storedRecord(deps.webPages, evidenceId));
    }
    const images = (await records.get(evidenceId))?.images;
    if (!Array.isArray(images)) continue;
    const range = { kind: "offset" as const, start: offset, end: offset + length };
    const room = MAX_IMAGE_MENTIONS - mentions.length;
    for (const mention of mentionImages(deps.artifacts, images, range, room)) {
      if (!mentions.some((entry) => entry.imageId === mention.imageId)) mentions.push(mention);
    }
  }
  return mentions;
}

/** Keeps the leading mentions whose serialized size fits the room left in a result. */
export function fitImages(images: readonly ImageMention[], room: number): ImageMention[] {
  let used = 0;
  const fitted: ImageMention[] = [];
  for (const image of images) {
    used += JSON.stringify(image).length + 1;
    if (used > room) break;
    fitted.push(image);
  }
  return fitted;
}

/** The `images` field of a tool result, empty when the passages hold no described image. */
export async function passageImages(
  deps: Pick<PageSearchDeps, "webPages" | "artifacts"> | undefined,
  passages: readonly PassageSpan[],
): Promise<{ images?: ImageMention[] }> {
  const images = deps ? await imagesOfPassages(deps, passages) : [];
  return images.length > 0 ? { images } : {};
}
