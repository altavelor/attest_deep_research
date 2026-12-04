import { shortenFindings } from "./findingFit";
import { MAX_RESEARCH_SECTION_BYTES } from "./limits";
import type { DeepResearchSection } from "./types";

/**
 * Fits a research section into the size cap by dropping its oldest plan snapshots, then its oldest
 * history entries, and then shortening the findings of the active research. Returns null when
 * that is not enough.
 */
export function fitResearchSection(section: DeepResearchSection): DeepResearchSection | null {
  const withoutSnapshots = [...section.history];
  for (let index = withoutSnapshots.length - 1; index >= 0; index--) {
    const { plan, ...entry } = withoutSnapshots[index]!;
    if (!plan) continue;
    const candidate = { ...section, history: withoutSnapshots };
    if (sectionBytes(candidate) <= MAX_RESEARCH_SECTION_BYTES) return candidate;
    withoutSnapshots[index] = entry;
  }
  let history = withoutSnapshots;
  for (;;) {
    const candidate = { ...section, history };
    const excess = sectionBytes(candidate) - MAX_RESEARCH_SECTION_BYTES;
    if (excess <= 0) return candidate;
    if (history.length === 0) {
      const active = candidate.active && shortenFindings(candidate.active, excess);
      return active ? { ...candidate, active } : null;
    }
    history = history.slice(0, -1);
  }
}

function sectionBytes(section: DeepResearchSection): number {
  return new TextEncoder().encode(JSON.stringify(section)).length;
}
