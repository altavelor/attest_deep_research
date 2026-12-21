import { ZipArchive, decodeXmlEntities, normalizeText } from "../common";
import { attribute, joinArchivePath, xmlTags } from "../archiveXml";
import { docxTextWithAnchors } from "../documentAnchors";
import { boundedNames, collectArchiveImages, type ArchivePlacement } from "./archiveImages";
import { placementContext } from "./placedDescription";
import type { DocumentImageExtractor, DocumentImageInput, DocumentImageRef } from "./types";

export class DocxImageExtractor implements DocumentImageExtractor {
  supports(path: string): boolean {
    return /\.docx$/i.test(path);
  }

  extract(input: DocumentImageInput): DocumentImageRef[] {
    if (!this.supports(input.path)) return [];
    try {
      const archive = ZipArchive.read(input.data);
      const media = docxMediaEntries(archive);
      const documentXml = archive.text("word/document.xml");
      const placed = documentXml ? docxPlacements(archive, documentXml, new Set(media)) : undefined;
      const rest = media.filter((entry) => !placed?.entries.has(entry));
      return collectArchiveImages(
        archive,
        [...(placed?.placements ?? []), ...rest.map((entry) => ({ entry }))],
        input.metadataOnly === true,
        placed?.context,
      );
    } catch {
      return [];
    }
  }
}

function docxMediaEntries(archive: ZipArchive): string[] {
  return boundedNames(archive)
    .filter((name) => name.toLowerCase().startsWith("word/media/"))
    .sort();
}

/**
 * Lists the pictures of the document body in the order they appear, each with the alternative text
 * authored in its drawing and the offset of its place in the text. Pictures are found through the
 * document relationships; one used twice is listed at its first place.
 */
function docxPlacements(archive: ZipArchive, documentXml: string, media: ReadonlySet<string>) {
  const targetById = new Map<string, string>();
  const rels = archive.text("word/_rels/document.xml.rels") ?? "";
  for (const relationship of xmlTags(rels, "Relationship")) {
    const id = attribute(relationship, "Id");
    const target = attribute(relationship, "Target");
    if (id && target) targetById.set(id, joinArchivePath("word", decodeXmlEntities(target)));
  }

  const anchored = docxTextWithAnchors(documentXml);
  const offsetByOrdinal = new Map(anchored.anchors.map(({ ordinal, offset }) => [ordinal, offset]));
  const entries = new Set<string>();
  const placements: ArchivePlacement[] = [];
  for (const [ordinal, drawing] of anchored.drawings.entries()) {
    const entry = targetById.get(drawing.embed);
    if (!entry || !media.has(entry) || entries.has(entry)) continue;
    entries.add(entry);
    const authored = attribute(drawing.docPr, "descr") ?? attribute(drawing.docPr, "name");
    const offset = offsetByOrdinal.get(ordinal);
    placements.push({
      entry,
      ...(authored ? { alt: decodeXmlEntities(authored).slice(0, 300) } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });
  }
  return { placements, entries, context: placementContext(normalizeText(anchored.text)) };
}
