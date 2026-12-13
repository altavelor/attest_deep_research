import type { AnswerArtifact } from "@core/media";
import type { RetrievedChunk } from "@core/model";
import { expandShortWebCitations, webUrlEvidenceIndex } from "./citations";
import { validatePublicWebUrl } from "./WebUrlPolicy";

/**
 * Reads the citation ids of charts and blocks by the rules of the answer text, so a bracketed id, a
 * page address or a shortened web id names its evidence. An id that matches no evidence stays,
 * without brackets, for the source registry to drop.
 */
export function resolveArtifactCitations(
  artifacts: readonly AnswerArtifact[],
  evidence: readonly RetrievedChunk[],
): AnswerArtifact[] {
  const urlToEvidenceId = webUrlEvidenceIndex(evidence);
  const evidenceIds = evidence.map(({ id }) => id);
  const resolve = (written: string): string => {
    const trimmed = written.trim();
    const bracketed = trimmed.startsWith("[") && trimmed.endsWith("]");
    const label = bracketed ? trimmed.slice(1, -1).trim() : trimmed;
    const page = validatePublicWebUrl(label.replace(/^url:/u, "").trim());
    if (page.ok) return urlToEvidenceId.get(page.url) ?? label;
    return expandShortWebCitations(`[${label}]`, evidenceIds).slice(1, -1);
  };
  return artifacts.map((artifact) =>
    artifact.type === "image-gallery" || !artifact.citationIds
      ? artifact
      : { ...artifact, citationIds: [...new Set(artifact.citationIds.map(resolve))] },
  );
}
