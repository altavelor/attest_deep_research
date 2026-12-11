import { isDocumentReadTool, type UnreadWebEvidence } from "@core/research";
import {
  MAX_FINDING_CITATION_TOKENS,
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
import { canonicalSourceKey } from "@core/chat/sourceRegistry";
import type { RetrievedChunk } from "@core/model";
import {
  boundedUnreadUrls,
  openedEvidenceIds,
  unreadWebChunks,
  type ResearchEvidenceSnapshot,
} from "@application/sources";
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

/**
 * Lists the ids of the cited web chunks, given as registered evidence whose ids are no longer the snapshot's,
 * whose address the branch never opened.
 */
function unreadCitedPageIds(
  snapshot: ResearchEvidenceSnapshot,
  citedChunks: readonly RetrievedChunk[],
): string[] {
  const opened = openedEvidenceIds(snapshot);
  const openedUrls = new Set(
    snapshot.evidence.flatMap((chunk) =>
      chunk.source.kind === "web" && opened.has(chunk.id) ? [chunk.source.url] : [],
    ),
  );
  return [
    ...new Set(
      citedChunks
        .filter((chunk) => chunk.source.kind === "web" && !openedUrls.has(chunk.source.url))
        .map((chunk) => chunk.id),
    ),
  ];
}

/** Returns the registry source keys of the web pages the branch opened, under any address form. */
function openedPageKeys(snapshot: ResearchEvidenceSnapshot): Set<string> {
  const opened = openedEvidenceIds(snapshot);
  return new Set(
    snapshot.evidence.flatMap(({ id, source }) =>
      source.kind === "web" && opened.has(id) ? [canonicalSourceKey(source)] : [],
    ),
  );
}

/** Counts the distinct cited web chunks, given as registered evidence, whose address the branch never opened. */
export function countCitedUnreadWebPages(
  snapshot: ResearchEvidenceSnapshot,
  citedChunks: readonly RetrievedChunk[],
): number {
  return unreadCitedPageIds(snapshot, citedChunks).length;
}

/**
 * Returns the finding's own citation tokens that rest on a cited web page the branch never opened.
 * A page opened under another address form of the same registry source counts as opened.
 */
export function unreadCitedWebPageTokens(
  snapshot: ResearchEvidenceSnapshot,
  citedChunks: readonly RetrievedChunk[],
  citationTokens: readonly string[],
): string[] {
  const own = new Set(citationTokens);
  const openedPages = openedPageKeys(snapshot);
  const read = new Set(
    citedChunks
      .filter(({ source }) => openedPages.has(canonicalSourceKey(source)))
      .map(({ id }) => id),
  );
  return unreadCitedPageIds(snapshot, citedChunks).filter(
    (token) => own.has(token) && !read.has(token),
  );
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
 * Returns the finding's own citation tokens, mapped through the revisions, whose cited web page the branch never opened.
 * A revision that also holds an opened page, under any address form of its source, counts as opened.
 */
export function unreadCitedWebSourceTokens(
  snapshot: ResearchEvidenceSnapshot,
  citedEvidenceIds: ReadonlySet<string>,
  revisionOf: ReadonlyMap<string, string>,
  citationTokens: readonly string[],
): string[] {
  const own = new Set(citationTokens);
  const openedPages = openedPageKeys(snapshot);
  const read = new Set(
    snapshot.evidence.flatMap(({ id, source }) =>
      openedPages.has(canonicalSourceKey(source)) ? (revisionOf.get(id) ?? []) : [],
    ),
  );
  const tokens = unreadWebChunks(snapshot)
    .filter((chunk) => citedEvidenceIds.has(chunk.id))
    .flatMap((chunk) => revisionOf.get(chunk.id) ?? []);
  return [...new Set(tokens)].filter((token) => own.has(token) && !read.has(token));
}

/** Returns the bounded unread handoff, with cited search hits first. */
export function unreadWebFinding(
  snapshot: ResearchEvidenceSnapshot,
  citedEvidenceIds: ReadonlySet<string>,
  handoff?: UnreadWebEvidence,
): Pick<BranchFinding, "unreadSources" | "unreadSourceCount"> {
  const unread = unreadWebChunks(snapshot);
  const urls = boundedUnreadUrls([
    ...unread.filter(({ id }) => citedEvidenceIds.has(id)).map(({ url }) => url),
    ...(handoff?.urls ?? []),
    ...unread.map(({ url }) => url),
  ]);
  return {
    unreadSourceCount: Math.min(
      MAX_FINDING_CITATION_TOKENS,
      Math.max(new Set(unread.map(({ id }) => id)).size, handoff?.count ?? 0),
    ),
    ...(urls.length > 0 ? { unreadSources: urls } : {}),
  };
}
