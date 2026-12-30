import { imagesInRange, MAX_IMAGE_MENTIONS, type ImageCandidate } from "@core/media";
import type { ExtractedChunk } from "@core/model";

/** Markdown notes and word-processor and book files place their images in the text; other formats are never scanned. */
export function hasPositionedImages(path: string): boolean {
  return /\.(md|markdown|docx|epub|fb2)$/i.test(path);
}

function offsetRange(chunk: ExtractedChunk, returnedChars: number) {
  const { source } = chunk;
  if (!("startOffset" in source) || source.startOffset === undefined) return undefined;
  const end =
    returnedChars < chunk.text.length || source.endOffset === undefined
      ? source.startOffset + returnedChars
      : source.endOffset;
  return { kind: "offset" as const, start: source.startOffset, end };
}

/**
 * Selects the candidates positioned inside the text a note read returned, chunk by chunk, each once
 * and at most eight. A chunk without an offset range, or cut short, contributes only what it kept.
 */
export function noteChunkImages(
  candidates: readonly ImageCandidate[],
  chunks: readonly ExtractedChunk[],
  returnedChars: readonly number[],
): ImageCandidate[] {
  const selected = new Map<string, ImageCandidate>();
  chunks.forEach((chunk, index) => {
    const range = offsetRange(chunk, returnedChars[index] ?? 0);
    if (!range) return;
    for (const candidate of imagesInRange(candidates, range)) selected.set(candidate.id, candidate);
  });
  return [...selected.values()].slice(0, MAX_IMAGE_MENTIONS);
}
