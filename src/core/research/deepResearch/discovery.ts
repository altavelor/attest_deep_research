import type { ResearchHypothesis, ResearchNote, ResearchObservation } from "./discoveryTypes";
import { MAX_RESEARCH_NOTES } from "./limits";

export const USER_OBSERVATION_LIMITATION = "reported, not independently checked";

/**
 * Returns the status a hypothesis revision has from its own observations: any contradicting
 * observation disconfirms it, only supporting ones support it, no observation leaves it untested
 * and anything else is inconclusive. A disconfirmed revision is never changed.
 */
export function reduceHypothesis(
  hypothesis: ResearchHypothesis,
  observations: readonly ResearchObservation[],
): ResearchHypothesis {
  if (hypothesis.status === "disconfirmed") return hypothesis;
  const own = new Set(hypothesis.observationIds);
  const verdicts = observations
    .filter((observation) => own.has(observation.observationId))
    .map((observation) => observation.verdict);
  const status =
    verdicts.length === 0
      ? "untested"
      : verdicts.includes("contradicts")
        ? "disconfirmed"
        : verdicts.every((verdict) => verdict === "supports")
          ? "supported"
          : "inconclusive";
  return { ...hypothesis, status };
}

/** Returns the latest revision of every hypothesis, in the order the hypotheses were first proposed. */
export function currentHypotheses(hypotheses: readonly ResearchHypothesis[]): ResearchHypothesis[] {
  const latest = new Map<string, ResearchHypothesis>();
  for (const hypothesis of hypotheses) {
    const known = latest.get(hypothesis.hypothesisId);
    if (!known || known.revision < hypothesis.revision) {
      latest.set(hypothesis.hypothesisId, hypothesis);
    }
  }
  return [...latest.values()];
}

/** Returns the current and disconfirmed hypothesis revisions in their reporting order. */
export function reportedHypotheses(
  hypotheses: readonly ResearchHypothesis[],
): ResearchHypothesis[] {
  const key = ({ hypothesisId, revision }: ResearchHypothesis): string =>
    `${hypothesisId}#${revision}`;
  const current = new Set(currentHypotheses(hypotheses).map(key));
  return hypotheses.filter((item) => item.status === "disconfirmed" || current.has(key(item)));
}

/**
 * Keeps at most `MAX_RESEARCH_NOTES` notes, dropping the oldest first except notes that share a
 * citation token with an observation of a current hypothesis.
 */
export function boundNotes(
  notes: readonly ResearchNote[],
  referencedTokens: ReadonlySet<string>,
  max: number = MAX_RESEARCH_NOTES,
): ResearchNote[] {
  const kept = [...notes];
  for (let index = 0; kept.length > max && index < kept.length;) {
    if (kept[index]!.citationTokens.some((token) => referencedTokens.has(token))) index += 1;
    else kept.splice(index, 1);
  }
  return kept.length > max ? kept.slice(kept.length - max) : kept;
}
