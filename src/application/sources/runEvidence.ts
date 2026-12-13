import { citedSubAgentLabels } from "@core/research";
import type { ResearchEvidenceSnapshot } from "./evidence";
import { normalizeCitationTokens, webUrlEvidenceIndex } from "./citations";

export const MAX_EXPORTED_WEB = 25;

/** Keeps all non-web, opened and cited evidence, plus the earliest unread hits that fit. */
export function selectRunEvidence(
  snapshot: ResearchEvidenceSnapshot,
  answerText: string,
  citedIds: readonly string[] = [],
): ResearchEvidenceSnapshot {
  const web = snapshot.evidence.flatMap(({ id, source }) =>
    source.kind === "web" ? [{ id, source }] : [],
  );
  if (web.length <= MAX_EXPORTED_WEB) return snapshot;

  const cited = new Set([...citedSubAgentLabels(answerText, web), ...citedIds]);
  const normalized = normalizeCitationTokens(answerText, webUrlEvidenceIndex(snapshot.evidence), {
    allowUnregisteredWebReferences: false,
  });
  const normalizedCitations = citedSubAgentLabels(normalized.text, web);
  const keptWeb = new Set<string>();
  const unread: string[] = [];
  for (const { id, source } of web) {
    if (
      source.wasContentFetched ||
      cited.has(id) ||
      cited.has(`url:${source.url}`) ||
      normalizedCitations.has(id)
    ) {
      keptWeb.add(id);
    } else {
      unread.push(id);
    }
  }
  for (const id of unread) {
    if (keptWeb.size >= MAX_EXPORTED_WEB) break;
    keptWeb.add(id);
  }

  const evidence = snapshot.evidence.filter(
    ({ id, source }) => source.kind !== "web" || keptWeb.has(id),
  );
  const ids = new Set(evidence.map(({ id }) => id));
  return Object.freeze({
    evidence: Object.freeze(evidence),
    citations: Object.freeze(snapshot.citations.filter(({ id }) => ids.has(id))),
    provenance: Object.freeze(snapshot.provenance.filter(({ evidenceId }) => ids.has(evidenceId))),
  });
}
