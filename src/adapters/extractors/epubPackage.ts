import { imageFormatFromMimeType } from "@core/media";
import { attribute, joinArchivePath, xmlTags } from "./archiveXml";
import { decodeXmlEntities, ZipArchive } from "./common";

export interface EpubPackage {
  chapters: string[];
  imagePaths: Set<string>;
}

interface ManifestItem {
  href: string;
  mediaType: string;
}

/**
 * Reads the spine chapters and the image entries of an EPUB package. The strict form requires every
 * chapter and joins paths as the text extractor always has; the lenient form resolves `..` segments
 * and skips chapters the archive lacks.
 */
export function readEpubPackage(archive: ZipArchive, lenient: boolean): EpubPackage {
  const packagePath = readRootfilePath(requireEntry(archive, "META-INF/container.xml"));
  const packageXml = requireEntry(archive, packagePath);
  const manifest = readManifest(packageXml);
  const directory = packagePath.split("/").slice(0, -1).join("/");
  const resolve = (href: string): string =>
    lenient ? joinArchivePath(directory, href) : joinZipPath(directory, href);

  const chapters = readSpineIds(packageXml)
    .map((id) => manifest.get(id))
    .filter((item): item is ManifestItem => item !== undefined)
    .map((item) => resolve(decodeXmlEntities(item.href)))
    .filter((path) => !lenient || archive.text(path) !== undefined);
  const imagePaths = new Set(
    [...manifest.values()]
      .filter((item) => imageFormatFromMimeType(item.mediaType) !== undefined)
      .map((item) => joinArchivePath(directory, decodeXmlEntities(item.href))),
  );
  return { chapters, imagePaths };
}

export function requireEntry(archive: ZipArchive, path: string): string {
  const text = archive.text(path);

  if (text === undefined) {
    throw new Error(`Missing ZIP entry: ${path}`);
  }

  return text;
}

function readRootfilePath(containerXml: string): string {
  for (const rootfile of xmlTags(containerXml, "rootfile")) {
    const path = attribute(rootfile, "full-path");

    if (path) {
      return decodeXmlEntities(path);
    }
  }

  throw new Error("EPUB rootfile was not found.");
}

function readManifest(packageXml: string): Map<string, ManifestItem> {
  const manifest = new Map<string, ManifestItem>();

  for (const item of xmlTags(packageXml, "item")) {
    const id = attribute(item, "id");
    const href = attribute(item, "href");

    if (id && href) {
      manifest.set(id, { href, mediaType: attribute(item, "media-type") ?? "" });
    }
  }

  return manifest;
}

function readSpineIds(packageXml: string): string[] {
  return [...xmlTags(packageXml, "itemref")]
    .map((itemref) => attribute(itemref, "idref"))
    .filter((id): id is string => id !== undefined);
}

function joinZipPath(directory: string, path: string): string {
  return [directory, path].filter(Boolean).join("/").replace(/\/+/g, "/");
}
