import { accessMarksOf, type EvidenceAccess, type RetrievedChunk } from "@core/model";
import type { ConversationSource } from "./sourceRegistry";

/**
 * Records on each source how the evidence registered for it was read. A mark is never removed,
 * and a web page never counts as read from the vault index.
 */
export function markSourceAccess(
  sources: ConversationSource[],
  evidence: readonly RetrievedChunk[],
  revisionIdByEvidenceId: ReadonlyMap<string, string>,
): ConversationSource[] {
  const marks = new Map<string, EvidenceAccess>();
  for (const chunk of evidence) {
    const revisionId = revisionIdByEvidenceId.get(chunk.id);
    if (!revisionId) continue;
    marks.set(revisionId, { ...marks.get(revisionId), ...accessMarksOf(chunk) });
  }
  let changed = false;
  const marked = sources.map((source) => {
    const read: EvidenceAccess = {};
    for (const { id } of source.revisions) Object.assign(read, marks.get(id));
    if (source.identity.kind === "web") delete read.readFromVaultIndex;
    const added =
      (read.readDirectly && !source.readDirectly) ||
      (read.readFromVaultIndex && !source.readFromVaultIndex);
    if (!added) return source;
    changed = true;
    return { ...source, ...read };
  });
  return changed ? marked : sources;
}
