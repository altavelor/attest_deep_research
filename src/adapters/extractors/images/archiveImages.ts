import { hasDecodableDimensions, IMAGE_EXTRACTION_LIMITS, imageFormatFromPath } from "@core/media";
import type { ZipArchive } from "../common";
import { describePlacement, type PlacementContext } from "./placedDescription";
import type { DocumentImageRef } from "./types";

export interface ArchivePlacement {
  entry: string;
  alt?: string;
  offset?: number;
}

/**
 * Turns the placed entries of an archive into image references in the order given. Bytes are kept
 * and bounded only for a byte read; a scan for metadata lists every readable image, up to the
 * guard against hostile files.
 */
export function collectArchiveImages(
  archive: ZipArchive,
  placements: readonly ArchivePlacement[],
  metadataOnly: boolean,
  context?: PlacementContext,
): DocumentImageRef[] {
  const refs: DocumentImageRef[] = [];
  let totalBytes = 0;

  for (const { entry, alt, offset } of placements) {
    if (refs.length >= IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument) break;
    if (!isSafeArchiveEntry(entry)) continue;
    const format = imageFormatFromPath(entry);
    if (!format) continue;
    const bytes = archive.bytes(entry);
    if (!bytes || bytes.length === 0) continue;
    if (!metadataOnly && bytes.length > IMAGE_EXTRACTION_LIMITS.maxEncodedBytes) continue;
    if (!hasDecodableDimensions(bytes, format)) continue;
    if (!metadataOnly) {
      totalBytes += bytes.length;
      if (totalBytes > IMAGE_EXTRACTION_LIMITS.maxTotalEncodedBytes) break;
    }

    refs.push({
      locator: `zip:${entry}`,
      format,
      ...(alt ? { alt } : {}),
      ...describePlacement(context, alt, offset),
      ...(metadataOnly ? {} : { data: new Uint8Array(bytes) }),
    });
  }
  return refs;
}

export function boundedNames(archive: ZipArchive): string[] {
  return archive.names().slice(0, IMAGE_EXTRACTION_LIMITS.maxArchiveEntries);
}

function isSafeArchiveEntry(entry: string): boolean {
  if (!entry || entry.startsWith("/") || entry.includes("\\")) return false;
  return !entry.split("/").some((segment) => segment === ".." || segment === "");
}
