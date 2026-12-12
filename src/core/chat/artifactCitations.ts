import type { AnswerArtifact } from "@core/media";

/**
 * Rewrites the citation ids of charts and blocks to registry revisions, dropping ids the registry
 * does not know. Returns the rewritten artifacts and the revisions they cite.
 */
export function bindArtifactCitations(
  artifacts: readonly AnswerArtifact[],
  revisionIdByEvidenceId: ReadonlyMap<string, string>,
  registryRevisionIds: ReadonlySet<string>,
): { artifacts: AnswerArtifact[]; revisionIds: Set<string> } {
  const revisionIds = new Set<string>();
  const bound = artifacts.map((artifact) => {
    if (artifact.type === "image-gallery" || !artifact.citationIds) return artifact;
    const { citationIds, ...rest } = artifact;
    const known = [
      ...new Set(citationIds.map((id) => revisionIdByEvidenceId.get(id) ?? id)),
    ].filter((id) => registryRevisionIds.has(id));
    for (const id of known) revisionIds.add(id);
    return known.length > 0 ? { ...rest, citationIds: known } : rest;
  });
  return { artifacts: bound, revisionIds };
}

/** Lists the citation ids the charts and blocks of an answer carry. */
export function artifactCitationIds(artifacts: readonly AnswerArtifact[] = []): string[] {
  return artifacts.flatMap((artifact) =>
    artifact.type === "image-gallery" ? [] : (artifact.citationIds ?? []),
  );
}
