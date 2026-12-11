import type { BranchClaim } from "./branchClaims";
import {
  MIN_FINDING_SHARE_CHARS,
  findingExcerpt,
  omittedCharsField,
  withCitationTokens,
} from "./findingBounds";
import type { BranchExecution, BranchFinding, ResearchState } from "./types";

/**
 * Returns the research with enough data of its findings shortened to make its stored form at least
 * `excess` bytes smaller, or null when its findings do not hold that much. What is cut is recorded
 * on each finding, and nothing else of the research changes.
 */
export function shortenFindings(state: ResearchState, excess: number): ResearchState | null {
  const { discovery, verification } = state;
  const holders = [
    ...state.executions,
    ...(discovery?.executions ?? []),
    ...(verification?.followUps ?? []),
  ].filter((execution) => execution.finding);
  const shortened = shortenedBy(
    holders.map((execution) => execution.finding!),
    excess,
  );
  if (!shortened) return null;
  const findings = new Map(holders.map((execution, index) => [execution, shortened[index]!]));
  const replaced = (executions: readonly BranchExecution[]): BranchExecution[] =>
    executions.map((execution) => {
      const finding = findings.get(execution);
      return finding && finding !== execution.finding ? { ...execution, finding } : execution;
    });
  return {
    ...state,
    executions: replaced(state.executions),
    discovery: discovery && { ...discovery, executions: replaced(discovery.executions) },
    verification: verification && { ...verification, followUps: replaced(verification.followUps) },
  };
}

/**
 * Cuts texts to a common length, so that the longest give way first, down to the smallest share a
 * prompt gives a finding. Claims then leave the end of whichever list is largest, one at a time,
 * and only then are texts cut below that share.
 */
function shortenedBy(findings: readonly BranchFinding[], excess: number): BranchFinding[] | null {
  const claimCounts = findings.map((finding) => finding.claims?.length ?? 0);
  const cutTo = (limit: number): BranchFinding[] =>
    findings.map((finding, index) => shortenedFinding(finding, limit, claimCounts[index]!));
  const original = storedBytes(findings);
  const enough = (limit: number): boolean => original - storedBytes(cutTo(limit)) >= excess;
  const floor = MIN_FINDING_SHARE_CHARS;
  if (enough(floor)) {
    const longest = Math.max(...findings.map((finding) => finding.text.length));
    return cutTo(highestEnough(floor, longest, enough));
  }
  const atFloor = cutTo(floor);
  let saved = original - storedBytes(atFloor);
  while (saved < excess) {
    const index = largestClaimList(findings, claimCounts);
    if (index < 0) return enough(0) ? cutTo(highestEnough(0, floor, enough)) : null;
    claimCounts[index]! -= 1;
    const next = shortenedFinding(findings[index]!, floor, claimCounts[index]!);
    saved += storedBytes(atFloor[index]) - storedBytes(next);
    atFloor[index] = next;
  }
  return atFloor;
}

/**
 * Returns a finding with its text cut to a length and only its first claims, recording both cuts.
 * A shortened finding keeps only the sources that its kept text or a kept claim still cites.
 */
export function shortenedFinding(
  finding: BranchFinding,
  textLimit: number,
  claimCount: number = finding.claims?.length ?? 0,
): BranchFinding {
  const excerpt = findingExcerpt(finding.text, textLimit);
  const { claims = [], ...rest } = finding;
  const kept = claims.slice(0, claimCount);
  const dropped = claims.length - kept.length;
  if (excerpt.omitted === 0 && dropped === 0) return finding;
  return {
    ...withCitationTokens(rest, stillCited(finding.citationTokens, excerpt.text, kept)),
    text: excerpt.text,
    ...(kept.length > 0 ? { claims: kept } : {}),
    ...omittedCharsField(finding.omittedChars, excerpt.omitted),
    ...(dropped > 0 ? { omittedClaims: (finding.omittedClaims ?? 0) + dropped } : {}),
  };
}

/**
 * Returns the sources that a stored text still names in brackets or that a kept claim cites. The
 * search for a fitting length runs it on every step, so it does not parse the text as Markdown.
 */
function stillCited(
  tokens: readonly string[],
  text: string,
  claims: readonly BranchClaim[],
): string[] {
  const claimed = new Set(claims.flatMap((claim) => claim.citationTokens));
  return tokens.filter((token) => claimed.has(token) || text.includes(`[${token}]`));
}

/** Returns the index of the finding whose remaining claims take the most room, or -1 without any. */
function largestClaimList(
  findings: readonly BranchFinding[],
  claimCounts: readonly number[],
): number {
  const sizes = findings.map((finding, index) =>
    claimCounts[index]! > 0 ? storedBytes(finding.claims!.slice(0, claimCounts[index])) : 0,
  );
  const largest = Math.max(0, ...sizes);
  return largest > 0 ? sizes.indexOf(largest) : -1;
}

/** Returns the highest length that is still enough, between one that is and one that is not. */
export function highestEnough(
  low: number,
  high: number,
  enough: (limit: number) => boolean,
): number {
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (enough(middle)) low = middle;
    else high = middle;
  }
  return low;
}

function storedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
