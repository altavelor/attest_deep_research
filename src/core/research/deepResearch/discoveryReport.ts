import type { ResearchHypothesis } from "./discoveryTypes";
import type { ResearchDiscovery } from "./types";
import { USER_OBSERVATION_LIMITATION, currentHypotheses } from "./discovery";
import { label, type ResearchLabels } from "./reportLabels";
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
  return currentHypotheses(discovery.hypotheses)
    .filter((hypothesis) => !isVerified(discovery, hypothesis))
    .slice(0, MAX_CONTESTED_POINTS)
    .map((hypothesis) => {
      const sources = sourceObservations(discovery, hypothesis);
      return {
        claim: hypothesis.claim,
        alternative: hypothesis.alternative,
        status: hypothesis.status,
        quotes: sources
          .flatMap((entry) => (entry.quote === null ? [] : [entry.quote]))
          .slice(0, MAX_CONTESTED_QUOTES)
          .map((quote) => quote.slice(0, MAX_CONTESTED_QUOTE_CHARS)),
        userReports: userReportsOf(discovery, hypothesis),
        citationTokens: [...new Set(sources.flatMap((entry) => entry.citationTokens))].slice(
          0,
          MAX_CLAIM_TOKENS,
        ),
      };
    });
}

/**
 * Lists the claims a source check supported with a quote from the sources: the claim, the quotes
 * and the citation tokens of its source observations. They are checked statements, not disputes.
 */
export function verifiedClaims(discovery: ResearchDiscovery | null): VerifiedClaim[] {
  if (!discovery) return [];
  return currentHypotheses(discovery.hypotheses)
    .filter((hypothesis) => isVerified(discovery, hypothesis))
    .slice(0, MAX_CONTESTED_POINTS)
    .map((hypothesis) => {
      const sources = sourceObservations(discovery, hypothesis);
      return {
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
      };
    });
}

/**
 * Renders the hypotheses section of a report. Support only from sources is labelled "supported by
 * literature" and never as validated; user observations carry their limitations; disconfirmed
 * revisions and the alternatives of surviving hypotheses are always listed. Every model- or
 * user-written text passes `clean` with the citation tokens of that hypothesis's own observations.
 */
export function hypothesesSection(
  discovery: ResearchDiscovery | null,
  labels: ResearchLabels,
  clean: (text: string, allowed: ReadonlySet<string>) => string = (text) => text,
): string {
  if (!discovery || discovery.hypotheses.length === 0) return "";
  const current = new Set(
    currentHypotheses(discovery.hypotheses).map(
      (entry) => `${entry.hypothesisId}#${entry.revision}`,
    ),
  );
  const lines = discovery.hypotheses
    .filter(
      (entry) =>
        entry.status === "disconfirmed" || current.has(`${entry.hypothesisId}#${entry.revision}`),
    )
    .map((entry) => {
      const allowed = new Set(
        discovery.observations
          .filter((observation) => entry.observationIds.includes(observation.observationId))
          .flatMap((observation) => observation.citationTokens),
      );
      const text = (value: string): string => inline(clean(value, allowed));
      const alternative =
        entry.status === "disconfirmed"
          ? ""
          : ` ${label(labels, "alternative", { text: text(entry.alternative) })}`;
      const line = label(labels, "hypothesisLine", {
        label: text(labelOf(discovery, entry, labels)),
        claim: text(entry.claim),
        revision: entry.revision,
      });
      return `- ${line}${alternative}`;
    });
  const omissions = discovery.omissions.map((entry) => `- ${inline(clean(entry, new Set()))}`);
  return [
    `## ${labels.hypotheses}`,
    lines.join("\n"),
    ...(omissions.length > 0 ? [labels.knownOmissions, omissions.join("\n")] : []),
  ].join("\n\n");
}

function labelOf(
  discovery: ResearchDiscovery,
  hypothesis: ResearchHypothesis,
  labels: ResearchLabels,
): string {
  const own = discovery.observations.filter((entry) =>
    hypothesis.observationIds.includes(entry.observationId),
  );
  const user = own.filter((entry) => entry.producer === "user");
  const status = statusLabel(hypothesis.status, labels);
  if (user.length === 0) {
    if (unsettled(hypothesis) && skippedTest(discovery, hypothesis)) {
      return label(labels, "skippedObservation", { status });
    }
    return hypothesis.status === "supported" ? labels.supportedByLiterature : status;
  }
  const limitations = [...new Set(user.flatMap((entry) => entry.limitations))].map((entry) =>
    entry === USER_OBSERVATION_LIMITATION ? labels.observationLimitation : entry,
  );
  return label(labels, "byUserObservation", { status, limitations: limitations.join("; ") });
}

function statusLabel(status: ResearchHypothesis["status"], labels: ResearchLabels): string {
  if (status === "supported") return labels.statusSupported;
  if (status === "disconfirmed") return labels.statusDisconfirmed;
  if (status === "inconclusive") return labels.statusInconclusive;
  return labels.statusUntested;
}

function unsettled(hypothesis: ResearchHypothesis): boolean {
  return hypothesis.status === "untested" || hypothesis.status === "inconclusive";
}

function skippedTest(discovery: ResearchDiscovery, hypothesis: ResearchHypothesis): boolean {
  return (
    discovery.observationsSkipped === true &&
    discovery.tests.some(
      (test) =>
        test.kind === "supplied-observation" &&
        test.status === "unavailable" &&
        test.hypothesisId === hypothesis.hypothesisId &&
        test.hypothesisRevision === hypothesis.revision,
    )
  );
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

function isVerified(discovery: ResearchDiscovery, hypothesis: ResearchHypothesis): boolean {
  return hypothesis.status === "supported" && sourceObservations(discovery, hypothesis).length > 0;
}

function sourceObservations(discovery: ResearchDiscovery, hypothesis: ResearchHypothesis) {
  return discovery.observations.filter(
    (entry) =>
      entry.producer === "source" && hypothesis.observationIds.includes(entry.observationId),
  );
}

function inline(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}
