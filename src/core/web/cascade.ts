import type { WebRequestTotals, WebSearchStage } from "@core/diagnosticsWeb";
import type { WebSourceCandidate } from "./sourceSelection";

export type { WebSearchStage };

export const DIRECT_STAGE_URLS = 8;
export const CASCADE_FIRST_WAVE_DIRECT = 2;
export const CASCADE_FIRST_WAVE_REFINE = 1;
export const CASCADE_NEXT_WAVE = 2;
export const CASCADE_WAVE_TIME_SHARE = 0.5;

/** Names the stage of a search scope: `direct` until it has seen `DIRECT_STAGE_URLS` distinct URLs, then `refine`. */
export function webSearchStage(totals: Pick<WebRequestTotals, "uniqueUrls">): WebSearchStage {
  return totals.uniqueUrls < DIRECT_STAGE_URLS ? "direct" : "refine";
}

/**
 * Splits ranked sources into waves that keep the ranked order. The first wave holds every `always`
 * source plus `first` others, taking the best of each distinct category before the rest; each later
 * wave holds the next `next` sources. A `cap` shortens the first wave and moves what it cut into the
 * wave after it.
 */
export function planWebWaves(
  candidates: readonly WebSourceCandidate[],
  sizes: { first: number; next: number; cap?: number },
): WebSourceCandidate[][] {
  const others = candidates.filter((candidate) => candidate.activation !== "always");
  const leaders = bestOfEachCategory(others);
  const chosen = new Set(
    [...leaders, ...others.filter((candidate) => !leaders.includes(candidate))].slice(
      0,
      sizes.first,
    ),
  );
  const opening = candidates.filter(
    (candidate) => candidate.activation === "always" || chosen.has(candidate),
  );
  const later = others.filter((candidate) => !chosen.has(candidate));
  const cap = Math.max(1, sizes.cap ?? opening.length);
  const waves = opening.length > 0 ? [opening.slice(0, cap)] : [];
  if (opening.length > cap) waves.push(opening.slice(cap));
  const step = Math.max(1, sizes.next);
  for (let start = 0; start < later.length; start += step) {
    waves.push(later.slice(start, start + step));
  }
  return waves;
}

function bestOfEachCategory(candidates: readonly WebSourceCandidate[]): WebSourceCandidate[] {
  const seen = new Set<string>();
  return candidates.filter(({ descriptor }) => {
    if (seen.has(descriptor.category)) return false;
    seen.add(descriptor.category);
    return true;
  });
}
