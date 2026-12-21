import { isRecord } from "@shared";
import { isNonNegativeInteger } from "@shared";
import {
  ELIGIBLE_IMAGE_FORMATS,
  MAX_DESCRIPTION_CHARS,
  type EligibleImageFormat,
  type ImageDescriptionSource,
  type ImagePosition,
} from "@core/media";

export const IMAGE_MANIFEST_FILE = "images.jsonl";

export const REQUIRED_INDEX_VERSION = 2;

export const IMAGE_MANIFEST_LIMITS = {
  maxEntries: 20_000,
  maxAltLength: 300,
  maxCaptionLength: 500,
  maxDescriptionLength: MAX_DESCRIPTION_CHARS,
} as const;

const DESCRIPTION_SOURCES: readonly string[] = ["alt", "caption", "attribute", "context"];

export interface ImageManifestEntry {
  documentPath: string;
  contentHash: string;
  format: EligibleImageFormat;
  locator: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
  description?: string;
  descriptionSource?: ImageDescriptionSource;
  position?: ImagePosition;
}

function isDescriptionSource(value: unknown): value is ImageDescriptionSource {
  return typeof value === "string" && DESCRIPTION_SOURCES.includes(value);
}

function isImagePosition(value: unknown): value is ImagePosition {
  return isRecord(value) && value.kind === "offset" && isNonNegativeInteger(value.at);
}

/** Keeps the description and position of a stored row only when each is well formed. */
function readDescriptionFields(
  value: Partial<Record<keyof ImageManifestEntry, unknown>>,
): Pick<ImageManifestEntry, "description" | "descriptionSource" | "position"> {
  const { description, descriptionSource, position } = value;
  return {
    ...(typeof description === "string" && description && isDescriptionSource(descriptionSource)
      ? {
          description: description.slice(0, IMAGE_MANIFEST_LIMITS.maxDescriptionLength),
          descriptionSource,
        }
      : {}),
    ...(isImagePosition(position)
      ? { position: { kind: "offset" as const, at: position.at } }
      : {}),
  };
}

/** Rebuilds a stored row from its known fields, dropping a description or position that is malformed. */
export function sanitizeImageManifestEntry(entry: ImageManifestEntry): ImageManifestEntry {
  const clean = { ...entry };
  delete clean.description;
  delete clean.descriptionSource;
  delete clean.position;
  return { ...clean, ...readDescriptionFields(entry) };
}

export function isImageManifestEntry(value: unknown): value is ImageManifestEntry {
  return (
    isRecord(value) &&
    typeof value.documentPath === "string" &&
    value.documentPath.length > 0 &&
    typeof value.contentHash === "string" &&
    typeof value.locator === "string" &&
    value.locator.length > 0 &&
    typeof value.format === "string" &&
    (ELIGIBLE_IMAGE_FORMATS as readonly string[]).includes(value.format) &&
    (value.alt === undefined || typeof value.alt === "string") &&
    (value.caption === undefined || typeof value.caption === "string") &&
    (value.width === undefined || isNonNegativeInteger(value.width)) &&
    (value.height === undefined || isNonNegativeInteger(value.height))
  );
}

/** Trims text fields and drops entries the manifest contract rejects. */
export function normalizeImageManifestEntries(
  entries: readonly ImageManifestEntry[],
): ImageManifestEntry[] {
  const normalized: ImageManifestEntry[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (normalized.length >= IMAGE_MANIFEST_LIMITS.maxEntries) break;
    const candidate: ImageManifestEntry = {
      documentPath: entry.documentPath,
      contentHash: entry.contentHash,
      format: entry.format,
      locator: entry.locator,
      ...(entry.alt ? { alt: entry.alt.slice(0, IMAGE_MANIFEST_LIMITS.maxAltLength) } : {}),
      ...(entry.caption
        ? { caption: entry.caption.slice(0, IMAGE_MANIFEST_LIMITS.maxCaptionLength) }
        : {}),
      ...(entry.width ? { width: Math.floor(entry.width) } : {}),
      ...(entry.height ? { height: Math.floor(entry.height) } : {}),
      ...readDescriptionFields(entry),
    };
    if (!isImageManifestEntry(candidate)) continue;
    const key = `${candidate.documentPath}#${candidate.locator}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(candidate);
  }
  return normalized;
}

export function serializeImageManifest(entries: readonly ImageManifestEntry[]): string {
  return normalizeImageManifestEntries(entries)
    .map((entry) => JSON.stringify(entry))
    .join("\n");
}

/** Tolerates partially written or corrupt lines; unreadable entries are skipped. */
export function parseImageManifest(content: string): ImageManifestEntry[] {
  const entries: ImageManifestEntry[] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isImageManifestEntry(parsed)) entries.push(sanitizeImageManifestEntry(parsed));
    } catch {
      continue;
    }
  }
  return entries;
}

/** Absent `indexVersion` means the legacy layout, which is version 0. */
export function manifestIndexVersion(manifest: { indexVersion?: number } | null): number {
  return manifest?.indexVersion ?? 0;
}

export function requiresIndexRebuildForImages(manifest: { indexVersion?: number } | null): boolean {
  return manifestIndexVersion(manifest) < REQUIRED_INDEX_VERSION;
}
