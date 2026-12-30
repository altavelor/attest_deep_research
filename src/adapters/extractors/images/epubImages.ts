import { ZipArchive, normalizeText } from "../common";
import { epubTextWithAnchors } from "../documentAnchors";
import { collectArchiveImages, type ArchivePlacement } from "./archiveImages";
import { placementContext } from "./placedDescription";
import type { DocumentImageExtractor, DocumentImageInput, DocumentImageRef } from "./types";

export class EpubImageExtractor implements DocumentImageExtractor {
  supports(path: string): boolean {
    return /\.epub$/i.test(path);
  }

  extract(input: DocumentImageInput): DocumentImageRef[] {
    if (!this.supports(input.path)) return [];
    try {
      const archive = ZipArchive.read(input.data);
      const anchored = epubTextWithAnchors(archive, true);
      return collectArchiveImages(
        archive,
        epubPlacements(anchored),
        input.metadataOnly === true,
        placementContext(normalizeText(anchored.text)),
      );
    } catch {
      return [];
    }
  }
}

/**
 * Lists the manifest images that spine chapters show, in reading order, each at the place of its
 * first tag. A book whose spine shows none yields none, rather than exposing covers and unused
 * package assets.
 */
function epubPlacements(anchored: ReturnType<typeof epubTextWithAnchors>): ArchivePlacement[] {
  const offsetByOrdinal = new Map(anchored.anchors.map(({ ordinal, offset }) => [ordinal, offset]));
  const seen = new Set<string>();
  const placements: ArchivePlacement[] = [];
  for (const [ordinal, image] of anchored.images.entries()) {
    if (!image.path || !anchored.imagePaths.has(image.path) || seen.has(image.path)) continue;
    seen.add(image.path);
    const offset = offsetByOrdinal.get(ordinal);
    placements.push({
      entry: image.path,
      ...(image.alt ? { alt: image.alt.slice(0, 300) } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });
  }
  return placements;
}
