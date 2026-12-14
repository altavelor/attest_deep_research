import type { RetrievedChunk } from "./source";

export type EvidenceAccess = Pick<RetrievedChunk, "readDirectly" | "readFromVaultIndex">;

/** Returns the access marks a value has set, ignoring anything but `true`. */
export function accessMarksOf({
  readDirectly,
  readFromVaultIndex,
}: EvidenceAccess): EvidenceAccess {
  return {
    ...(readDirectly === true ? { readDirectly } : {}),
    ...(readFromVaultIndex === true ? { readFromVaultIndex } : {}),
  };
}

/** Adds to each chunk the access marks of every chunk with its id, so dropping a duplicate loses none. */
export function shareAccessMarks(
  chunks: readonly RetrievedChunk[],
  others: readonly RetrievedChunk[],
): RetrievedChunk[] {
  const marks = new Map<string, EvidenceAccess>();
  for (const other of others) {
    marks.set(other.id, { ...marks.get(other.id), ...accessMarksOf(other) });
  }
  return chunks.map((chunk) => ({ ...chunk, ...marks.get(chunk.id) }));
}
