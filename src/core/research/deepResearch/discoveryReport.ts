import type { ResearchHypothesis } from "./discoveryTypes";
import type { ResearchDiscovery } from "./types";
import { currentHypotheses, reduceHypothesis } from "./discovery";
import { MAX_CLAIM_TOKENS } from "./verification";

export interface ContestedPoint {
  claim: string;
  alternative: string;
  status: ResearchHypothesis["status"];
  quotes: string[];
  userReports: string[];
  citationTokens: string[];
}

export interface VerifiedClaim {
  claim: string;
  quotes: string[];
  userReports: string[];
  citationTokens: string[];
}

const MAX_CONTESTED_POINTS = 12;
const MAX_CONTESTED_QUOTES = 2;
const MAX_CONTESTED_QUOTE_CHARS = 400;

/**
 * Lists the points the sources disagree on: each current hypothesis that no source check
 * supported, with its alternative, its status after the checks, the quotes and citation tokens of
 * its source observations, and the results the user reported for it.
 */
export function contestedPoints(discovery: ResearchDiscovery | null): ContestedPoint[] {
  if (!discovery) return [];
  return sourceAssessments(discovery)
    .filter(({ status }) => status !== "supported")
    .slice(0, MAX_CONTESTED_POINTS)
    .map(({ hypothesis, status, sources }) => ({
      claim: hypothesis.claim,
      alternative: hypothesis.alternative,
      status,
      quotes: sources
        .flatMap((entry) => (entry.quote === null ? [] : [entry.quote]))
        .slice(0, MAX_CONTESTED_QUOTES)
        .map((quote) => quote.slice(0, MAX_CONTESTED_QUOTE_CHARS)),
      userReports: userReportsOf(discovery, hypothesis),
      citationTokens: [...new Set(sources.flatMap((entry) => entry.citationTokens))].slice(
        0,
        MAX_CLAIM_TOKENS,
      ),
    }));
}

/**
 * Lists the claims a source check supported with a quote from the sources: the claim, the quotes
 * and the citation tokens of its source observations. They are checked statements, not disputes.
 */
export function verifiedClaims(discovery: ResearchDiscovery | null): VerifiedClaim[] {
  if (!discovery) return [];
  return sourceAssessments(discovery)
    .filter(({ status }) => status === "supported")
    .slice(0, MAX_CONTESTED_POINTS)
    .map(({ hypothesis, sources }) => ({
      claim: hypothesis.claim,
      quotes: sources
        .flatMap((entry) => (entry.quote === null ? [] : [entry.quote]))
        .slice(0, MAX_CONTESTED_QUOTES)
        .map((quote) => quote.slice(0, MAX_CONTESTED_QUOTE_CHARS)),
      userReports: userReportsOf(discovery, hypothesis),
      citationTokens: [...new Set(sources.flatMap((entry) => entry.citationTokens))].slice(
        0,
        MAX_CLAIM_TOKENS,
      ),
    }));
}

function userReportsOf(discovery: ResearchDiscovery, hypothesis: ResearchHypothesis): string[] {
  return discovery.observations
    .filter(
      (entry) =>
        entry.producer === "user" && hypothesis.observationIds.includes(entry.observationId),
    )
    .flatMap((entry) => (entry.quote === null ? [] : [entry.quote]))
    .slice(0, MAX_CONTESTED_QUOTES)
    .map((quote) => quote.slice(0, MAX_CONTESTED_QUOTE_CHARS));
}

/** Assesses the current hypotheses for synthesis using only their own source observations. */
function sourceAssessments(discovery: ResearchDiscovery) {
  const observations = discovery.observations.filter((entry) => entry.producer === "source");
  return currentHypotheses(discovery.hypotheses).map((hypothesis) => {
    const sources = observations.filter((entry) =>
      hypothesis.observationIds.includes(entry.observationId),
    );
    const { status } = reduceHypothesis({ ...hypothesis, status: "untested" }, sources);
    return { hypothesis, status, sources };
  });
}
