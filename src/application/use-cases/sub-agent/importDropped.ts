import {
  MAX_DROPPED_LABEL_CHARS,
  MAX_DROPPED_LABELS,
  type SubAgentChildEvidence,
} from "@core/research";

export interface DroppedEvidenceSummary {
  droppedEvidence?: number;
  droppedLabels?: string[];
}

/** Returns the dropped-evidence fields of a prepared import that are present, for its stored record. */
export function droppedFieldsOf(prepared: DroppedEvidenceSummary): DroppedEvidenceSummary {
  const { droppedEvidence, droppedLabels } = prepared;
  return {
    ...(droppedEvidence !== undefined ? { droppedEvidence } : {}),
    ...(droppedLabels ? { droppedLabels } : {}),
  };
}

/**
 * Summarises the child evidence an import did not admit: the number of dropped items, zero
 * included, and the bounded ids of the first ones. An id that is a URL is cut at its query or
 * fragment so a secret in it is never stored.
 */
export function droppedEvidenceSummary(
  items: readonly SubAgentChildEvidence[],
  admitted: readonly SubAgentChildEvidence[],
): DroppedEvidenceSummary {
  const kept = new Set(admitted);
  const dropped = items.filter((item) => !kept.has(item));
  return {
    droppedEvidence: dropped.length,
    ...(dropped.length > 0
      ? {
          droppedLabels: dropped.slice(0, MAX_DROPPED_LABELS).map((item) => storedLabel(item.id)),
        }
      : {}),
  };
}

function storedLabel(id: string): string {
  const cut = id.includes("://") ? id.split(/[?#]/u)[0]! : id;
  return cut.slice(0, MAX_DROPPED_LABEL_CHARS);
}
