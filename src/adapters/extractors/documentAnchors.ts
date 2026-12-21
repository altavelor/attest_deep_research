import { IMAGE_EXTRACTION_LIMITS } from "@core/media";
import { attribute, joinArchivePath, safeDecodeXml, xmlBlocks } from "./archiveXml";
import { decodeXmlEntities, normalizeText, ZipArchive } from "./common";
import { readEpubPackage, requireEntry } from "./epubPackage";

export interface TextWithAnchors {
  text: string;
  anchors: Array<{ ordinal: number; offset: number }>;
}

export interface DocxDrawing {
  embed: string;
  docPr: string;
}

export interface DocxAnchoredText extends TextWithAnchors {
  drawings: DocxDrawing[];
}

export interface PlacedImageTag {
  path?: string;
  alt?: string;
}

export interface EpubAnchoredText extends TextWithAnchors {
  images: PlacedImageTag[];
  imagePaths: Set<string>;
}

export interface Fb2AnchoredText extends TextWithAnchors {
  images: Array<{ id: string }>;
}

const MAX_DRAWING_CHARS = 4000;
const IMAGE_TAG = /^<(?:img|image)\b/i;
const FB2_IMAGE_TAG = /^<image\b/i;
const FB2_HREF = /\s(?:[\w.-]{1,32}:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

/** Gives the length that the text before a point has once `normalizeText` has cleaned it. */
export function anchoredOffset(rawPrefix: string): number {
  return normalizeText(rawPrefix).length;
}

/**
 * Maps ascending offsets in a raw text to offsets in `normalizeText(raw)` in one pass, each equal to
 * `anchoredOffset` of the raw prefix. Blanks that end a prefix are left out, as the cleaned text
 * has them only when something follows.
 */
export function anchoredOffsets(raw: string, rawOffsets: readonly number[]): number[] {
  const mapped: number[] = [];
  let checkpoint = 0;
  let length = 0;
  let scanned = 0;
  let contentEnd = 0;
  for (const rawOffset of rawOffsets) {
    for (const stop = Math.min(rawOffset, raw.length); scanned < stop; scanned += 1) {
      if (!/\s/.test(raw[scanned])) contentEnd = scanned + 1;
    }
    if (contentEnd > checkpoint) {
      const segment = raw.slice(checkpoint, contentEnd);
      length =
        checkpoint === 0 ? anchoredOffset(segment) : length + anchoredOffset(`x${segment}`) - 1;
      checkpoint = contentEnd;
    }
    mapped.push(length);
  }
  return mapped;
}

/**
 * Does what `stripXmlTags` does and reports where the tags the caller picked stood in the text
 * it returns, at most `limit` of them. Entities are decoded between tags only, which gives the
 * same text because no entity can span a tag.
 */
export function stripXmlTagsWithMarks(
  xml: string,
  isMark: (tag: string) => boolean,
  limit: number,
): { text: string; marks: Array<{ tag: string; offset: number }> } {
  const pieces: string[] = [];
  const marks: Array<{ tag: string; offset: number }> = [];
  let length = 0;
  let cursor = 0;
  let from = 0;
  for (let open = xml.indexOf("<", from); open !== -1; open = xml.indexOf("<", from)) {
    const close = xml.indexOf(">", open + 1);
    if (close === -1) break;
    if (close === open + 1) {
      from = close;
      continue;
    }
    const tag = xml.slice(open, close + 1);
    const piece = decodeXmlEntities(xml.slice(cursor, open));
    pieces.push(piece, " ");
    length += piece.length;
    if (marks.length < limit && isMark(tag)) marks.push({ tag, offset: length });
    length += 1;
    cursor = close + 1;
    from = cursor;
  }
  pieces.push(decodeXmlEntities(xml.slice(cursor)));
  return { text: pieces.join(""), marks };
}

function docxDrawings(documentXml: string): Array<DocxDrawing & { index: number }> {
  const drawings: Array<DocxDrawing & { index: number }> = [];
  for (const block of xmlBlocks(documentXml, "w:drawing", MAX_DRAWING_CHARS)) {
    if (drawings.length >= IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument) break;
    const embed = /r:embed="([^"]+)"/.exec(block.inner)?.[1];
    if (embed) {
      const docPr = /<wp:docPr\b[^>]*>/i.exec(block.inner)?.[0] ?? "";
      drawings.push({ index: block.innerStart, embed, docPr });
    }
  }
  return drawings;
}

/**
 * Builds the text of a DOCX body, paragraphs joined by a blank line, and notes where each drawing
 * with an embedded picture stood. An anchor's ordinal is the drawing's place in `drawings`.
 */
export function docxTextWithAnchors(documentXml: string): DocxAnchoredText {
  const drawings = docxDrawings(documentXml);
  const parts: string[] = [];
  const rawOffsets: number[] = [];
  const ordinals: number[] = [];
  let length = 0;
  let next = 0;

  for (const paragraph of xmlBlocks(documentXml, "w:p")) {
    while (next < drawings.length && drawings[next].index < paragraph.innerStart) next += 1;
    let text = "";
    const place = (): void => {
      const start = parts.length > 0 && text ? length + 2 : length;
      rawOffsets.push(start + text.length);
      ordinals.push(next);
      next += 1;
    };
    for (const run of xmlBlocks(paragraph.inner, "w:t")) {
      while (
        next < drawings.length &&
        drawings[next].index < paragraph.innerStart + run.innerStart
      ) {
        place();
      }
      text += decodeXmlEntities(run.inner);
    }
    while (next < drawings.length && drawings[next].index < paragraph.innerEnd) place();
    if (text) {
      length += (parts.length > 0 ? 2 : 0) + text.length;
      parts.push(text);
    }
  }

  const text = parts.join("\n\n");
  const offsets = anchoredOffsets(text, rawOffsets);
  return {
    text,
    anchors: ordinals.map((ordinal, index) => ({ ordinal, offset: offsets[index] })),
    drawings,
  };
}

/**
 * Builds the text of an EPUB, spine chapters stripped of tags and joined by a blank line, and notes
 * where each `img` or `image` tag stood. The lenient form is for image scans of packages whose
 * text cannot be read.
 */
export function epubTextWithAnchors(archive: ZipArchive, lenient = false): EpubAnchoredText {
  const { chapters, imagePaths } = readEpubPackage(archive, lenient);
  const parts: string[] = [];
  const images: PlacedImageTag[] = [];
  const rawOffsets: number[] = [];
  let length = 0;

  for (const [index, path] of chapters.entries()) {
    const base = length + (index > 0 ? 2 : 0);
    const directory = path.split("/").slice(0, -1).join("/");
    const placed = new Map<string, PlacedImageTag>();
    const stripped = stripXmlTagsWithMarks(
      requireEntry(archive, path),
      (tag) => {
        if (!IMAGE_TAG.test(tag)) return false;
        const image = placedImageTag(tag, directory);
        if (lenient && !(image.path !== undefined && imagePaths.has(image.path))) return false;
        placed.set(tag, image);
        return true;
      },
      IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument - images.length,
    );
    for (const mark of stripped.marks) {
      images.push(placed.get(mark.tag)!);
      rawOffsets.push(base + mark.offset);
    }
    parts.push(stripped.text);
    length = base + stripped.text.length;
  }

  const text = parts.join("\n\n");
  const offsets = anchoredOffsets(text, rawOffsets);
  return {
    text,
    anchors: offsets.map((offset, ordinal) => ({ ordinal, offset })),
    images,
    imagePaths,
  };
}

function placedImageTag(tag: string, directory: string): PlacedImageTag {
  const src = attribute(tag, "src") ?? attribute(tag, "xlink:href") ?? attribute(tag, "href");
  const alt = attribute(tag, "alt");
  return {
    ...(src ? { path: joinArchivePath(directory, safeDecodeXml(src)) } : {}),
    ...(alt ? { alt: safeDecodeXml(alt) } : {}),
  };
}

/**
 * Builds the text of the first FB2 body, tags stripped, and notes where each `image` tag that
 * names a binary stood. An anchor's ordinal is the tag's place in `images`.
 */
export function fb2TextWithAnchors(source: string): Fb2AnchoredText {
  let body: string | undefined;
  for (const block of xmlBlocks(source, "body")) {
    body = block.inner;
    break;
  }
  if (!body) throw new Error("FB2 body was not found.");
  const images: Array<{ id: string }> = [];
  const stripped = stripXmlTagsWithMarks(
    body,
    (tag) => FB2_IMAGE_TAG.test(tag) && fb2ImageId(tag) !== undefined,
    IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument,
  );
  for (const mark of stripped.marks) images.push({ id: fb2ImageId(mark.tag)! });
  const offsets = anchoredOffsets(
    stripped.text,
    stripped.marks.map((mark) => mark.offset),
  );
  return {
    text: stripped.text,
    anchors: offsets.map((offset, ordinal) => ({ ordinal, offset })),
    images,
  };
}

function fb2ImageId(tag: string): string | undefined {
  const match = FB2_HREF.exec(tag);
  return (match?.[1] ?? match?.[2])?.replace(/^#/, "").trim() || undefined;
}
