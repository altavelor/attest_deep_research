import { isDocumentReadTool } from "@core/research";
import {
  MAX_FINDING_CITATION_TOKENS,
  MAX_UNREAD_SOURCE_CHARS,
  MAX_UNREAD_SOURCES,
  applyPriorCitations,
  parseBranchClaims,
  priorPassages,
} from "@core/research/deepResearch";
import type {
  BranchAllocation,
  BranchFinding,
  BranchRunRef,
  BranchUsage,
  ResearchWork,
} from "@core/research/deepResearch";
import type { RetrievedChunk } from "@core/model";
import type { ResearchEvidenceSnapshot } from "@application/sources";
import { redactSensitiveText } from "@shared";

export const RESEARCH_BRANCH_MAX_RESULT_CHARS = 120_000;

/**
 * Runs one attempt of a research work within its allocation. Implementations differ only in where
 * the attempt runs; a runner that measured its use reports it through `usage` after the attempt, and
 * a runner that delegated it names the child run through `runRef` and its outcome through `childRun`.
 */
export interface BranchRunner {
  readonly path: "main" | "sub-agent";
  run(
    work: ResearchWork,
    allocation: BranchAllocation,
    signal: AbortSignal,
  ): Promise<BranchFinding>;
  usage?(workId: string): BranchUsage | null;
  runRef?(workId: string): BranchRunRef | null;
  childRun?(workId: string): BranchChildRun | null;
}

export interface BranchChildRun {
  outcome: string;
  evidenceCount: number;
}

/** A branch attempt that cannot succeed on retry, such as a branch sharing no source with the chat. */
export class BranchUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BranchUnavailableError";
  }
}

/** Signals that a branch attempt ended without any finding text. */
export class BranchNoFindingsError extends Error {
  constructor() {
    super("The branch produced no findings.");
    this.name = "BranchNoFindingsError";
  }
}

/** The branch's mapped child session refused the attempt before it started; the branch gets a new session. */
export class UnusableBranchSessionError extends Error {
  constructor(readonly sessionId: string) {
    super("The branch session can no longer be continued.");
    this.name = "UnusableBranchSessionError";
  }
}

/**
 * Returns an answer with the markers of handed-over sources turned into citations of those sources,
 * and the tokens it now cites that way. An answer of a work without a handoff is returned unchanged.
 */
export function withPriorCitations(
  work: ResearchWork,
  answer: string,
): { text: string; tokens: readonly string[] } {
  if (!work.priorCitations) return { text: answer, tokens: [] };
  const applied = applyPriorCitations(answer, work.priorCitations);
  return { text: applied.text.trim(), tokens: applied.tokens };
}

/** Lists the sources of a finding: its own first, then the handed-over ones its text still cites. */
export function findingCitationTokens(
  own: readonly string[],
  handedOver: readonly string[],
  cited: ReadonlySet<string>,
): string[] {
  return [...new Set([...own, ...handedOver.filter((token) => cited.has(token))])].slice(
    0,
    MAX_FINDING_CITATION_TOKENS,
  );
}

/**
 * Returns the claims field of a finding: the claims a gather work lists, with quotes checked against
 * the passages of the cited sources, handed-over ones included. It is empty for other works and for
 * a text without claims.
 */
export function claimsField(
  work: ResearchWork,
  text: string,
  passages: readonly { token: string; text: string }[],
): Pick<BranchFinding, "claims"> {
  if (work.kind !== "gather") return {};
  const byToken = new Map<string, string[]>();
  const handedOver = priorPassages(work.priorCitations ?? {}, redactSensitiveText);
  for (const passage of [...passages, ...handedOver]) {
    byToken.set(passage.token, [...(byToken.get(passage.token) ?? []), passage.text]);
  }
  const claims = parseBranchClaims(text, byToken);
  return claims.length > 0 ? { claims } : {};
}

/** Counts the evidence items of a snapshot whose content a branch opened rather than found in a search hit. */
export function openedDocuments(
  snapshot: ResearchEvidenceSnapshot,
  excludedEvidenceIds?: ReadonlySet<string>,
): number {
  return snapshot.provenance.filter(
    (entry) =>
      !excludedEvidenceIds?.has(entry.evidenceId) &&
      entry.calls.some((call) => isDocumentReadTool(call.tool)),
  ).length;
}

function openedEvidenceIds(snapshot: ResearchEvidenceSnapshot): Set<string> {
  return new Set(
    snapshot.provenance
      .filter((entry) => entry.calls.some((call) => isDocumentReadTool(call.tool)))
      .map((entry) => entry.evidenceId),
  );
}

function unreadWebChunks(snapshot: ResearchEvidenceSnapshot) {
  const opened = openedEvidenceIds(snapshot);
  return snapshot.evidence.filter((chunk) => chunk.source.kind === "web" && !opened.has(chunk.id));
}

/**
 * Counts the cited web chunks, given as registered evidence whose ids are no longer the snapshot's,
 * whose address the branch never opened.
 */
export function countCitedUnreadWebPages(
  snapshot: ResearchEvidenceSnapshot,
  citedChunks: readonly RetrievedChunk[],
): number {
  const opened = openedEvidenceIds(snapshot);
  const openedUrls = new Set(
    snapshot.evidence.flatMap((chunk) =>
      chunk.source.kind === "web" && opened.has(chunk.id) ? [chunk.source.url] : [],
    ),
  );
  return new Set(
    citedChunks
      .filter((chunk) => chunk.source.kind === "web" && !openedUrls.has(chunk.source.url))
      .map((chunk) => chunk.id),
  ).size;
}

/** Counts the distinct web pages a branch found in search hits and never opened, up to the stored count bound. */
export function countUnreadWebSources(snapshot: ResearchEvidenceSnapshot): number {
  const count = new Set(unreadWebChunks(snapshot).map((chunk) => chunk.id)).size;
  return Math.min(count, MAX_FINDING_CITATION_TOKENS);
}

/** Counts the distinct web pages a finding cites that the branch never opened, before any list is bounded. */
export function countCitedUnreadWebSources(
  snapshot: ResearchEvidenceSnapshot,
  citedEvidenceIds: ReadonlySet<string>,
): number {
  return new Set(
    unreadWebChunks(snapshot)
      .filter((chunk) => citedEvidenceIds.has(chunk.id))
      .map((chunk) => chunk.id),
  ).size;
}

/**
 * Lists the web pages a branch found in search hits and never opened, those its finding cites
 * first, as the gaps a later check of the branch should close. The list is bounded and has no repeats.
 */
export function unreadWebSources(
  snapshot: ResearchEvidenceSnapshot,
  citedEvidenceIds: ReadonlySet<string>,
): string[] {
  const unread = unreadWebChunks(snapshot);
  const ordered = [
    ...unread.filter((chunk) => citedEvidenceIds.has(chunk.id)),
    ...unread.filter((chunk) => !citedEvidenceIds.has(chunk.id)),
  ];
  const urls = ordered.map((chunk) => (chunk.source.kind === "web" ? chunk.source.url : ""));
  return [...new Set(urls)]
    .filter((url) => url !== "" && url.length <= MAX_UNREAD_SOURCE_CHARS)
    .slice(0, MAX_UNREAD_SOURCES);
}
