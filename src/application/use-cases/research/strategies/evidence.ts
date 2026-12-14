import { RetrievalResult } from "@application/contracts";
import { RetrievedChunk } from "@core/model";

export function graphEvidenceFromRetrieval(
  chunks: RetrievedChunk[],
  graphSourcePaths: string[],
): RetrievedChunk[] {
  if (graphSourcePaths.length === 0) {
    return [];
  }

  const graphPaths = new Set(graphSourcePaths);

  return chunks.filter((chunk) => "path" in chunk.source && graphPaths.has(chunk.source.path));
}

export function nonExplicitEvidence(
  evidence: RetrievedChunk[],
  explicitEvidence: RetrievedChunk[],
): RetrievedChunk[] {
  const explicitIds = new Set(explicitEvidence.map((chunk) => chunk.id));
  return evidence.filter((chunk) => !explicitIds.has(chunk.id));
}

export function asVaultIndexRead(chunk: RetrievedChunk): RetrievedChunk {
  return { ...chunk, readFromVaultIndex: true };
}

/** Marks a web chunk that holds the text of its page, not only a search snippet. */
export function asDirectPageRead(chunk: RetrievedChunk): RetrievedChunk {
  return chunk.source.kind === "web" && chunk.source.wasContentFetched
    ? { ...chunk, readDirectly: true }
    : chunk;
}

export function emptyRetrievalResult(): RetrievalResult {
  return {
    chunks: [],
    citations: [],
    usedFallback: false,
  };
}
