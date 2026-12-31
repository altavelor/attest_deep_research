import type { ChatResponseChunk } from "@core/agent";

/** Counts streamed text and reasoning once when a chunk also carries normalized events. */
export function streamedChunkChars(chunk: ChatResponseChunk): number {
  if (!chunk.events?.length) return chunk.content.length;
  let chars = 0;
  for (const event of chunk.events) {
    if (event.type === "text-delta" || event.type === "reasoning-delta") chars += event.text.length;
  }
  return chars;
}
