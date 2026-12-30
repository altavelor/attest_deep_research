import { AttestError } from "@core/errors";
import { inflateRaw, sha256Hex } from "@shared";
export { normalizeVaultPath as normalizePath } from "@shared";

import { decodeUtf8, encodeUtf8, readUint16LE, readUint32LE } from "./bytes";
import { DocumentFormat, DocumentSourceReference, ExtractedChunk } from "@core/model";

export interface DocumentExtractorOptions {
  maxChunkLength?: number;
  chunkOverlap?: number;
}

export interface TextPart {
  text: string;
  startOffset: number;
  endOffset: number;
}

export const DEFAULT_CHUNK_LENGTH = 800;
export const DEFAULT_CHUNK_OVERLAP = 120;

export function normalizeChunkOverlap(maxChunkLength: number, chunkOverlap?: number): number {
  const requestedOverlap = chunkOverlap ?? DEFAULT_CHUNK_OVERLAP;

  if (!Number.isFinite(requestedOverlap) || requestedOverlap <= 0) {
    return 0;
  }

  return Math.min(Math.floor(requestedOverlap), Math.max(0, maxChunkLength - 1));
}

export function createDocumentChunks(options: {
  path: string;
  format: DocumentFormat;
  text: string;
  maxChunkLength: number;
  chunkOverlap?: number;
}): ExtractedChunk[] {
  const normalizedText = normalizeText(options.text);

  if (!normalizedText) {
    return [];
  }

  const title = fileNameFromPath(options.path);

  return splitText(normalizedText, options.maxChunkLength, 0, options.chunkOverlap).map(
    (part, index) => {
      const sourceId = stableId(
        `${options.path}:${options.format}:${part.startOffset}:${part.endOffset}:${index}`,
      );
      const source: DocumentSourceReference = {
        id: sourceId,
        kind: "document",
        path: options.path,
        title,
        format: options.format,
        startOffset: part.startOffset,
        endOffset: part.endOffset,
      };

      return {
        id: sourceId,
        source,
        text: part.text,
        contentHash: stableId(part.text),
      };
    },
  );
}

export function readInputText(data: ArrayBuffer | string): string {
  return typeof data === "string" ? data : new TextDecoder().decode(data);
}

export function readInputBuffer(data: ArrayBuffer | string): Uint8Array {
  return typeof data === "string" ? encodeUtf8(data) : new Uint8Array(data);
}

export function fileNameFromPath(path: string): string {
  return path.split("/").at(-1) ?? path;
}

export function stableId(value: string): string {
  return sha256Hex(value);
}

export function normalizeText(value: string): string {
  const lines = value.replace(/\r\n/g, "\n").split("\n");
  for (let index = 0; index < lines.length - 1; index += 1) {
    const line = lines[index];
    let end = line.length;
    while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end -= 1;
    if (end < line.length) lines[index] = line.slice(0, end);
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, codePoint: string) =>
      String.fromCodePoint(Number.parseInt(codePoint, 16)),
    )
    .replace(/&#(\d+);/g, (_, codePoint: string) =>
      String.fromCodePoint(Number.parseInt(codePoint, 10)),
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function stripXmlTags(value: string): string {
  return decodeXmlEntities(value.replace(/<[^>]+>/g, " "));
}

export function extractionFailed(
  format: DocumentFormat,
  path: string,
  cause: unknown,
): AttestError {
  return new AttestError({
    code: "EXTRACTION_FAILED",
    message: `Attest could not read this ${format.toUpperCase()} file.`,
    cause,
    details: { path, format },
  });
}

export class ZipArchive {
  private readonly entries: Map<string, Uint8Array>;

  private constructor(entries: Map<string, Uint8Array>) {
    this.entries = entries;
  }

  static read(data: ArrayBuffer | string): ZipArchive {
    const buffer = readInputBuffer(data);
    const entries = new Map<string, Uint8Array>();
    let remainingBudget = MAX_ZIP_TOTAL_BYTES;
    const eocdOffset = findEndOfCentralDirectory(buffer);
    const centralDirectoryOffset = readUint32LE(buffer, eocdOffset + 16);
    const totalEntries = readUint16LE(buffer, eocdOffset + 10);
    let offset = centralDirectoryOffset;

    for (let index = 0; index < totalEntries; index += 1) {
      if (readUint32LE(buffer, offset) !== 0x02014b50) {
        throw new Error("Invalid ZIP central directory entry.");
      }

      const method = readUint16LE(buffer, offset + 10);
      const compressedSize = readUint32LE(buffer, offset + 20);
      const uncompressedSize = readUint32LE(buffer, offset + 24);
      const fileNameLength = readUint16LE(buffer, offset + 28);
      const extraLength = readUint16LE(buffer, offset + 30);
      const commentLength = readUint16LE(buffer, offset + 32);
      const localHeaderOffset = readUint32LE(buffer, offset + 42);
      const fileName = decodeUtf8(buffer, offset + 46, offset + 46 + fileNameLength);
      const compressedData = readLocalFileData(buffer, localHeaderOffset, compressedSize);

      if (!fileName.endsWith("/")) {
        const inflated = inflateZipEntry(compressedData, method, uncompressedSize, remainingBudget);
        remainingBudget -= inflated.length;
        entries.set(fileName, inflated);
      }

      offset += 46 + fileNameLength + extraLength + commentLength;
    }

    return new ZipArchive(entries);
  }

  text(path: string): string | undefined {
    const bytes = this.entries.get(path);

    return bytes ? decodeUtf8(bytes) : undefined;
  }

  bytes(path: string): Uint8Array | undefined {
    return this.entries.get(path);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }
}

const MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024;

function findEndOfCentralDirectory(buffer: Uint8Array): number {
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (readUint32LE(buffer, offset) === 0x06054b50) {
      return offset;
    }
  }

  throw new Error("ZIP end of central directory was not found.");
}

function readLocalFileData(buffer: Uint8Array, offset: number, compressedSize: number): Uint8Array {
  if (readUint32LE(buffer, offset) !== 0x04034b50) {
    throw new Error("Invalid ZIP local file header.");
  }

  const fileNameLength = readUint16LE(buffer, offset + 26);
  const extraLength = readUint16LE(buffer, offset + 28);
  const dataOffset = offset + 30 + fileNameLength + extraLength;

  return buffer.subarray(dataOffset, dataOffset + compressedSize);
}

/**
 * Inflates one archive entry, bounded by the size its central directory
 * declares. Archives are untrusted input, so an entry that expands past its own
 * header, or past the hard ceiling, is rejected instead of exhausting memory.
 */
function inflateZipEntry(
  data: Uint8Array,
  method: number,
  uncompressedSize: number,
  remainingBudget: number,
): Uint8Array {
  if (remainingBudget <= 0) {
    throw new Error("ZIP archive expands beyond the allowed total size.");
  }

  if (method === 0) {
    if (data.length > remainingBudget) {
      throw new Error("ZIP archive expands beyond the allowed total size.");
    }

    return data;
  }

  if (method === 8) {
    const declared = uncompressedSize > 0 ? uncompressedSize : MAX_ZIP_ENTRY_BYTES;
    const limit = Math.min(declared, MAX_ZIP_ENTRY_BYTES, remainingBudget);

    return inflateRaw(data, { maxOutputLength: limit });
  }

  throw new Error(`Unsupported ZIP compression method: ${method}`);
}

export function splitText(
  text: string,
  maxChunkLength: number,
  baseOffset = 0,
  chunkOverlap = DEFAULT_CHUNK_OVERLAP,
  keepLongWordOffsets = false,
): TextPart[] {
  const paragraphs = splitParagraphs(text, baseOffset);
  const parts: TextPart[] = [];
  const normalizedOverlap = normalizeChunkOverlap(maxChunkLength, chunkOverlap);
  let currentText = "";
  let currentStartOffset = 0;
  let currentEndOffset = 0;

  for (const paragraph of paragraphs) {
    if (paragraph.text.length > maxChunkLength) {
      flushCurrent();
      appendLongText(parts, paragraph, maxChunkLength, normalizedOverlap, keepLongWordOffsets);
      continue;
    }

    const separator = currentText ? "\n\n" : "";
    const nextText = `${currentText}${separator}${paragraph.text}`;

    const nextLength = keepLongWordOffsets
      ? paragraph.endOffset - currentStartOffset
      : nextText.length;
    if (currentText && nextLength > maxChunkLength) {
      flushCurrent();
    }

    if (!currentText) {
      currentStartOffset = paragraph.startOffset;
    }

    currentText = currentText ? `${currentText}\n\n${paragraph.text}` : paragraph.text;
    currentEndOffset = paragraph.endOffset;
  }

  flushCurrent();

  return addChunkOverlap(parts, maxChunkLength, normalizedOverlap, keepLongWordOffsets);

  function flushCurrent(): void {
    if (!currentText) {
      return;
    }

    parts.push({
      text: currentText,
      startOffset: currentStartOffset,
      endOffset: currentEndOffset,
    });

    currentText = "";
  }
}

function splitParagraphs(text: string, baseOffset: number): TextPart[] {
  const paragraphs: TextPart[] = [];
  const paragraphPattern = /\S[\s\S]*?(?=\r?\n\s*\r?\n|$)/g;
  let match: RegExpExecArray | null;

  while ((match = paragraphPattern.exec(text)) !== null) {
    const raw = match[0];
    const trimmed = raw.trim();

    if (trimmed) {
      const leadingWhitespaceLength = raw.length - raw.trimStart().length;
      paragraphs.push({
        text: trimmed,
        startOffset: baseOffset + match.index + leadingWhitespaceLength,
        endOffset: baseOffset + match.index + leadingWhitespaceLength + trimmed.length,
      });
    }
  }

  return paragraphs;
}

function appendLongText(
  chunks: TextPart[],
  part: TextPart,
  maxChunkLength: number,
  chunkOverlap: number,
  keepLongWordOffsets: boolean,
): void {
  const step = Math.max(
    1,
    maxChunkLength - Math.max(0, Math.min(chunkOverlap, maxChunkLength - 1)),
  );

  for (let start = 0; start < part.text.length; start += step) {
    const adjustedStart =
      start === 0 || keepLongWordOffsets ? start : alignToWordStart(part.text, start);
    const rawText = part.text.slice(adjustedStart, adjustedStart + maxChunkLength);
    if (keepLongWordOffsets) {
      const startOffset = part.startOffset + start;
      chunks.push({ text: rawText, startOffset, endOffset: startOffset + rawText.length });
      if (start + rawText.length === part.text.length) break;
      continue;
    }
    const leadingWhitespaceLength = rawText.length - rawText.trimStart().length;
    const text = rawText.trim();

    if (text) {
      chunks.push({
        text,
        startOffset: part.startOffset + adjustedStart + leadingWhitespaceLength,
        endOffset: part.startOffset + adjustedStart + leadingWhitespaceLength + text.length,
      });
    }
  }
}

function alignToWordStart(text: string, start: number): number {
  if (start <= 0 || /\s/.test(text[start] ?? "") || /\s/.test(text[start - 1] ?? "")) {
    return start;
  }

  for (let index = start - 1; index >= 0; index -= 1) {
    if (/\s/.test(text[index])) {
      return index + 1;
    }
  }

  return start;
}

function addChunkOverlap(
  parts: TextPart[],
  maxChunkLength: number,
  chunkOverlap: number,
  keepLongWordOffsets: boolean,
): TextPart[] {
  if (chunkOverlap <= 0 || parts.length <= 1) {
    return parts;
  }

  return parts.map((part, index) => {
    if (index === 0) {
      return part;
    }

    const previous = parts[index - 1];
    const separatorLength = 2;
    const partLength = keepLongWordOffsets ? part.endOffset - part.startOffset : part.text.length;
    const gap = keepLongWordOffsets
      ? Math.max(0, part.startOffset - previous.endOffset)
      : separatorLength;
    const availableOverlap = maxChunkLength - partLength - gap;

    if (!previous || availableOverlap <= 0) {
      return part;
    }

    const overlap = overlapSuffix(previous.text, Math.min(chunkOverlap, availableOverlap));

    if (
      !overlap ||
      (keepLongWordOffsets && previous.endOffset - overlap.length <= previous.startOffset)
    ) {
      return part;
    }

    return {
      text: `${overlap}\n\n${part.text}`,
      startOffset: Math.max(previous.startOffset, previous.endOffset - overlap.length),
      endOffset: part.endOffset,
    };
  });
}

function overlapSuffix(text: string, maxLength: number): string {
  const trimmed = text.trim();

  if (trimmed.length <= maxLength) {
    return trimmed;
  }

  const suffix = trimmed.slice(-maxLength);
  const boundary = suffix.search(/\s/);

  return boundary >= 0 ? suffix.slice(boundary).trim() : suffix.trim();
}
