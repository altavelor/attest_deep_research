import type { ChartArtifact } from "@core/media";
import type { RetrievedChunk } from "@core/model";
import {
  boundedReason,
  contestedPoints,
  distinctCitedSources,
  findingCharShare,
  findingExcerpt,
  verifiedClaims,
  formatWithoutModel,
  label,
  literalMarkdown,
  type BranchExecution,
  type ContestedPoint,
  type VerifiedClaim,
  type ResearchDiscovery,
  type ResearchLabels,
  type ResearchPlan,
  type ReportImageRequest,
} from "@core/research/deepResearch";
import type { ReportFinding, ReportSynthesisService } from "./ReportSynthesisService";
import { citationIdsFromText, removeUnknownCitationTokens } from "../strategies/citations";

export interface ReportWritingInput {
  question: string;
  plan: ResearchPlan;
  executions: readonly BranchExecution[];
  discovery: ResearchDiscovery | null;
  stopReason: string;
  stoppedEarly: boolean;
  labels: ResearchLabels;
  synthesis: ReportSynthesisService;
  spendRound(): boolean;
  now: Date;
  imagesAvailable?: boolean;
  resolveEvidence?(revisionIds: readonly string[]): RetrievedChunk[];
  signal?: AbortSignal;
  onText?(markdown: string, thinking: number): void;
}

export interface WrittenReport {
  markdown: string;
  synthesized: boolean;
  charts?: ChartArtifact[];
  imageRequests?: ReportImageRequest[];
  removedCitations: number;
  uncitedBranches: { branchId: string; title: string }[];
  summaryFailure?: string;
}

/**
 * Writes the report markdown. The model synthesizes it from the findings of every completed
 * branch and the contested points when a round remains; otherwise the findings are listed without
 * a model, and a failed synthesis returns its cause. It also counts the citations it removed and
 * names the branches whose findings cite no source.
 */
export async function writeReportMarkdown(input: ReportWritingInput): Promise<WrittenReport> {
  const { plan, stopReason, stoppedEarly, labels } = input;
  const cited = registryCitedFindings(input.executions, input.resolveEvidence);
  const fallback = withCitationNotes(
    formatWithoutModel(plan, cited.executions, stopReason, labels),
    cited.removedTokens,
    labels,
  );
  const titleOf = (branchId: string): string =>
    plan.branches.find((branch) => branch.branchId === branchId)?.title ?? branchId;
  const findings = cited.executions.flatMap((execution) =>
    execution.finding
      ? [
          {
            title: titleOf(execution.branchId),
            text: execution.finding.text.trim(),
            tokens: execution.finding.citationTokens,
            omittedChars: execution.finding.omittedChars,
          },
        ]
      : [],
  );
  const uncitedBranches = cited.executions
    .filter((execution) => execution.finding && execution.finding.citationTokens.length === 0)
    .map((execution) => ({ branchId: execution.branchId, title: titleOf(execution.branchId) }));
  const unsynthesized = { markdown: fallback, synthesized: false, uncitedBranches };
  if (findings.length === 0) {
    return { ...unsynthesized, removedCitations: cited.removedTokens };
  }
  if (!input.spendRound()) {
    return {
      ...unsynthesized,
      removedCitations: cited.removedTokens,
      summaryFailure: "No finalization round remained.",
    };
  }
  try {
    const synthesized = await input.synthesis.synthesize({
      question: input.question,
      now: input.now,
      plan,
      findings,
      contested: resolvedContested(input),
      verified: resolvedVerified(input),
      omissions: [...new Set([...plan.knownOmissions, ...(input.discovery?.omissions ?? [])])],
      ...(input.imagesAvailable ? { imagesAvailable: true } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onText ? { onText: input.onText } : {}),
    });
    const removedCitations = synthesized.removedTokens + cited.removedTokens;
    const noted = withCitationNotes(synthesized.markdown, removedCitations, labels);
    const markdown = withShortenedNote(noted, findings, labels);
    return {
      markdown: stoppedEarly
        ? `${markdown}\n\n${label(labels, "stopReasonLine", { reason: stopReason })}`
        : markdown,
      synthesized: true,
      charts: synthesized.charts,
      imageRequests: synthesized.imageRequests,
      removedCitations,
      uncitedBranches,
    };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return {
      ...unsynthesized,
      removedCitations: cited.removedTokens,
      summaryFailure: boundedReason(error instanceof Error ? error.message : "model error"),
    };
  }
}

/** Counts the distinct sources the report text cites that resolve in the source registry, a source once however many of its revisions are cited. */
export function citedSourceCount(
  markdown: string,
  resolve: ReportWritingInput["resolveEvidence"],
): number {
  if (!resolve) return 0;
  return distinctCitedSources(resolve([...citationIdsFromText(markdown)]).map((chunk) => chunk.id));
}

function resolvedContested(input: ReportWritingInput): ContestedPoint[] {
  const points = contestedPoints(input.discovery);
  const known = new Set(
    (input.resolveEvidence?.(points.flatMap((point) => point.citationTokens)) ?? []).map(
      (chunk) => chunk.id,
    ),
  );
  return points.map((point) => ({
    ...point,
    citationTokens: point.citationTokens.filter((token) => known.has(token)),
  }));
}

function resolvedVerified(input: ReportWritingInput): VerifiedClaim[] {
  const claims = verifiedClaims(input.discovery);
  const known = new Set(
    (input.resolveEvidence?.(claims.flatMap((claim) => claim.citationTokens)) ?? []).map(
      (chunk) => chunk.id,
    ),
  );
  return claims.map((claim) => ({
    ...claim,
    citationTokens: claim.citationTokens.filter((token) => known.has(token)),
  }));
}

/** Prefixes the report with the required branches that are missing, when any is. */
export function withMissingNote(
  markdown: string,
  missing: readonly { branchId: string; reason: string }[],
  plan: ResearchPlan,
  labels: ResearchLabels,
): string {
  const titleOf = (branchId: string): string =>
    plan.branches.find((branch) => branch.branchId === branchId)?.title ?? branchId;
  const required = missing.filter(
    (entry) =>
      plan.branches.find((branch) => branch.branchId === entry.branchId)?.priority === "required",
  );
  if (required.length === 0) return markdown;
  const names = required.map((entry) => literalMarkdown(titleOf(entry.branchId)));
  return `> ${label(labels, "partialReport", { branches: names.join(", ") })}\n\n${markdown}`;
}

/**
 * Keeps only the finding citations that resolve in the conversation source registry: unresolved
 * tokens leave the finding text and its listed sources and are counted.
 */
function registryCitedFindings(
  executions: readonly BranchExecution[],
  resolve: ReportWritingInput["resolveEvidence"],
): { executions: BranchExecution[]; removedTokens: number } {
  const stored = executions.flatMap((execution) => execution.finding?.citationTokens ?? []);
  const known = new Set((resolve?.(stored) ?? []).map((chunk) => chunk.id));
  let removedTokens = 0;
  const cited = executions.map((execution) => {
    const finding = execution.finding;
    if (!finding) return execution;
    const unknown = new Set(finding.citationTokens.filter((token) => !known.has(token)));
    removedTokens += unknown.size;
    return {
      ...execution,
      finding: {
        ...finding,
        text: removeUnknownCitationTokens(finding.text, known),
        citationTokens: finding.citationTokens.filter((token) => known.has(token)),
      },
    };
  });
  return { executions: cited, removedTokens };
}

function withCitationNotes(
  markdown: string,
  removedTokens: number,
  labels: ResearchLabels,
): string {
  return removedTokens > 0
    ? `${markdown}\n\n> ${label(labels, "removedCitations", { count: removedTokens })}`
    : markdown;
}

/**
 * Appends the topics whose findings were shortened in storage or in the synthesis request.
 */
function withShortenedNote(
  markdown: string,
  findings: readonly ReportFinding[],
  labels: ResearchLabels,
): string {
  const share = findingCharShare(findings.length);
  const topics = findings
    .filter(
      (finding) => (finding.omittedChars ?? 0) + findingExcerpt(finding.text, share).omitted > 0,
    )
    .map((finding) => literalMarkdown(finding.title));
  return topics.length > 0
    ? `${markdown}\n\n> ${label(labels, "shortenedFindings", { topics: topics.join(", ") })}`
    : markdown;
}
