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
    ...(droppedEvidence ? { droppedEvidence } : {}),
    ...(droppedLabels ? { droppedLabels } : {}),
  };
}

/**
 * Summarises the child evidence an import did not admit: the number of dropped items and the
 * bounded ids of the first ones. An import that dropped nothing returns an empty summary, and
 * URLs are never stored.
 */
export function droppedEvidenceSummary(
  items: readonly SubAgentChildEvidence[],
  admitted: readonly SubAgentChildEvidence[],
): DroppedEvidenceSummary {
  const kept = new Set(admitted);
  const dropped = items.filter((item) => !kept.has(item));
  if (dropped.length === 0) return {};
  return {
    droppedEvidence: dropped.length,
    droppedLabels: dropped
      .slice(0, MAX_DROPPED_LABELS)
      .map((item) => item.id.slice(0, MAX_DROPPED_LABEL_CHARS)),
  };
}
