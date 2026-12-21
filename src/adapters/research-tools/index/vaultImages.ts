import type { DocumentImageLookup } from "@application/ports";
import { MAX_IMAGE_MENTIONS, type ImageCandidate, type ImageMention } from "@core/media";
import type { SourceReference } from "@core/model";
import { mentionImages } from "../media/mentionImages";
import type { AnswerArtifactRegistry } from "../media/AnswerArtifactRegistry";

export interface VaultImageDeps {
  documentImages?: DocumentImageLookup;
  artifacts?: AnswerArtifactRegistry;
}

export interface VaultSpan {
  path: string;
  start: number;
  end: number;
}

/** The file range a vault Markdown fragment covers, or undefined for any other source. */
export function vaultSpanOf(
  source: SourceReference,
  returnedChars?: number,
): VaultSpan | undefined {
  if (source.kind !== "markdown") return undefined;
  const { startOffset, endOffset } = source;
  if (startOffset === undefined || endOffset === undefined || endOffset < startOffset) {
    return undefined;
  }
  const end =
    returnedChars === undefined ? endOffset : Math.min(endOffset, startOffset + returnedChars);
  return { path: source.path, start: startOffset, end };
}

/**
 * Lists the described images that sit inside the vault fragments a tool returns, fragments in
 * order, each image once and at most eight. A document the lookup fails on adds nothing.
 */
export async function vaultFragmentImages(
  deps: VaultImageDeps,
  spans: readonly VaultSpan[],
): Promise<ImageMention[]> {
  const { documentImages, artifacts } = deps;
  const mentions: ImageMention[] = [];
  if (!documentImages || !artifacts) return mentions;
  const lookups = new Map<string, Promise<ImageCandidate[]>>();
  const lookup = async (path: string): Promise<ImageCandidate[]> => {
    try {
      return await documentImages(path);
    } catch {
      return [];
    }
  };
  for (const { path, start, end } of spans) {
    if (mentions.length >= MAX_IMAGE_MENTIONS) break;
    if (!lookups.has(path)) lookups.set(path, lookup(path));
    const room = MAX_IMAGE_MENTIONS - mentions.length;
    const range = { kind: "offset" as const, start, end };
    for (const mention of mentionImages(artifacts, (await lookups.get(path))!, range, room)) {
      if (!mentions.some((entry) => entry.imageId === mention.imageId)) mentions.push(mention);
    }
  }
  return mentions;
}

/** Joins the images of page passages and vault fragments into the `images` field of one result. */
export function listedImages(...lists: ReadonlyArray<readonly ImageMention[] | undefined>): {
  images?: ImageMention[];
} {
  const images: ImageMention[] = [];
  for (const mention of lists.flatMap((list) => list ?? [])) {
    if (images.length < MAX_IMAGE_MENTIONS && !images.some((e) => e.imageId === mention.imageId)) {
      images.push(mention);
    }
  }
  return images.length > 0 ? { images } : {};
}
