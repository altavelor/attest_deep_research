import {
  hasDecodableDimensions,
  imageFormatFromMimeType,
  IMAGE_EXTRACTION_LIMITS,
  type EligibleImageFormat,
} from "@core/media";
import { attribute, xmlBlocks } from "../archiveXml";
import { decodeBase64 } from "../base64";
import { normalizeText, readInputText } from "../common";
import { fb2TextWithAnchors } from "../documentAnchors";
import { describePlacement, placementContext, type PlacementContext } from "./placedDescription";
import type { DocumentImageExtractor, DocumentImageInput, DocumentImageRef } from "./types";

interface Fb2Binary {
  id: string;
  format: EligibleImageFormat;
  base64: string;
  byteLength: number;
}

export class Fb2ImageExtractor implements DocumentImageExtractor {
  supports(path: string): boolean {
    return /\.fb2$/i.test(path);
  }

  extract(input: DocumentImageInput): DocumentImageRef[] {
    if (!this.supports(input.path)) return [];
    return extractFb2ImageRefs(readInputText(input.data), input.metadataOnly === true);
  }
}

/**
 * Pure scan over FB2 source; exported for tests and the index manifest. Binaries the body shows come
 * first, in reading order, each at the place of its first tag; the others follow in file order.
 */
export function extractFb2ImageRefs(source: string, metadataOnly: boolean): DocumentImageRef[] {
  const binaries = readBinaries(source);
  const { placed, context } = placedBinaries(source, binaries);
  const offsets = new Map(placed.map(({ binary, offset }) => [binary, offset]));
  const ordered = [...offsets.keys(), ...[...binaries.values()].filter((it) => !offsets.has(it))];
  const refs: DocumentImageRef[] = [];
  let totalBytes = 0;

  for (const binary of ordered) {
    if (refs.length >= IMAGE_EXTRACTION_LIMITS.maxRefsPerDocument) break;
    if (!metadataOnly && binary.byteLength > IMAGE_EXTRACTION_LIMITS.maxEncodedBytes) continue;

    let data: Uint8Array | undefined;
    if (!metadataOnly) {
      data = decodeBase64(binary.base64);
      if (!data || data.length === 0) continue;
      if (!hasDecodableDimensions(data, binary.format)) continue;
      totalBytes += binary.byteLength;
      if (totalBytes > IMAGE_EXTRACTION_LIMITS.maxTotalEncodedBytes) break;
    }

    refs.push({
      locator: `binary:${binary.id}`,
      format: binary.format,
      ...describePlacement(context, undefined, offsets.get(binary)),
      ...(data ? { data } : {}),
    });
  }
  return refs;
}

function readBinaries(source: string): Map<string, Fb2Binary> {
  const binaries = new Map<string, Fb2Binary>();
  for (const block of xmlBlocks(source, "binary")) {
    const id = attribute(block.tag, "id");
    const format = imageFormatFromMimeType(attribute(block.tag, "content-type"));
    if (!id || !format || binaries.has(id)) continue;

    const base64 = block.inner.replace(/\s+/g, "");
    if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) continue;
    binaries.set(id, { id, format, base64, byteLength: Math.floor((base64.length * 3) / 4) });
  }
  return binaries;
}

function placedBinaries(
  source: string,
  binaries: ReadonlyMap<string, Fb2Binary>,
): { placed: Array<{ binary: Fb2Binary; offset: number }>; context?: PlacementContext } {
  const placed: Array<{ binary: Fb2Binary; offset: number }> = [];
  try {
    const anchored = fb2TextWithAnchors(source);
    const seen = new Set<Fb2Binary>();
    for (const { ordinal, offset } of anchored.anchors) {
      const binary = binaries.get(anchored.images[ordinal].id);
      if (!binary || seen.has(binary)) continue;
      seen.add(binary);
      placed.push({ binary, offset });
    }
    return { placed, context: placementContext(normalizeText(anchored.text)) };
  } catch {
    return { placed };
  }
}
