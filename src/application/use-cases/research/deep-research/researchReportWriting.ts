import { removeArtifactMarkers, type ChartArtifact } from "@core/media";
import type { RetrievedChunk } from "@core/model";
import {
  boundedReason,
  closeOpenFence,
  contestedPoints,
  distinctCitedSources,
  findingExcerpt,
  verifiedClaims,
  formatWithoutModel,
  label,
  literalMarkdown,
  withCitationTokens,
  type BranchExecution,
  type ContestedPoint,
  type VerifiedClaim,
  type ResearchDiscovery,
  type ResearchLabels,
  type ResearchPlan,
  type ReportImageRequest,
} from "@core/research/deepResearch";
import {
  reportFindingShare,
  type ReportFinding,
  type ReportSynthesisInput,
  type ReportSynthesisService,
  type SynthesizedReport,
} from "./ReportSynthesisService";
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
 * branch and the contested points when a round remains, and a report cut by the output limit says
 * so; otherwise the findings are listed without a model, and a failed synthesis returns its cause.
 * It also counts the citations it removed and names the branches whose findings cite no source.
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
            unopenedTokens: execution.finding.unreadCitedTokens,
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
  const outcome = await synthesizeWithRetry(input, {
    question: input.question,
    now: input.now,
    plan,
    findings,
    contested: resolvedContested(input),
    verified: resolvedVerified(input),
    omissions: [...new Set([...plan.knownOmissions, ...(input.discovery?.omissions ?? [])])],
    ...(input.imagesAvailable ? { imagesAvailable: true } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!outcome.report) {
    return {
      ...unsynthesized,
      removedCitations: cited.removedTokens,
      summaryFailure: outcome.failure,
    };
  }
  const { report, concise } = outcome;
  const removedCitations = report.removedTokens + cited.removedTokens;
  const body = report.cut
    ? `${closeOpenFence(report.markdown)}\n\n> ${label(labels, "reportTruncated")}`
    : report.markdown;
  const noted = withUncitedNote(
    withCitationNotes(body, removedCitations, labels),
    uncitedBranches,
    labels,
  );
  const markdown = withShortenedNote(
    noted,
    findings,
    reportFindingShare(findings.length, concise),
    labels,
  );
  return {
    markdown: stoppedEarly
      ? `${markdown}\n\n${label(labels, "stopReasonLine", { reason: stopReason })}`
      : markdown,
    synthesized: true,
    charts: report.charts,
    imageRequests: report.imageRequests,
    removedCitations,
    uncitedBranches,
  };
}

interface SynthesisAttempt {
  report?: SynthesizedReport;
  concise: boolean;
  retry: boolean;
  failure?: string;
}

type SynthesisOutcome =
  { report: SynthesizedReport; concise: boolean } | { report?: undefined; failure: string };

/**
 * Synthesizes the report and, after a cut or a failure that is not an abort, once more concisely
 * when a finalization round remains. A whole report wins over the longer cut text; without any
 * text it returns the cause, which is the output limit when an attempt reached it.
 */
async function synthesizeWithRetry(
  input: ReportWritingInput,
  request: ReportSynthesisInput,
): Promise<SynthesisOutcome> {
  const first = await attemptSynthesis(input, request, false);
  const attempts = [first];
  if (first.retry) {
    if (input.signal?.aborted) throw new DOMException("Research stopped", "AbortError");
    if (input.spendRound()) attempts.push(await attemptSynthesis(input, request, true));
  }
  const written = attempts.flatMap(({ report, concise }) => (report ? [{ report, concise }] : []));
  const whole = written.find(({ report }) => !report.cut);
  if (whole) return whole;
  const [longest] = written
    .filter(({ report }) => textLength(report) > 0)
    .sort((left, right) => textLength(right.report) - textLength(left.report));
  return longest ?? { failure: (attempts.find((attempt) => attempt.report) ?? first).failure! };
}

async function attemptSynthesis(
  input: ReportWritingInput,
  request: ReportSynthesisInput,
  concise: boolean,
): Promise<SynthesisAttempt> {
  let thinkingWords = 0;
  try {
    const report = await input.synthesis.synthesize({
      ...request,
      ...(concise ? { concise } : {}),
      onText: (markdown, thinking) => {
        thinkingWords = thinking;
        input.onText?.(markdown, thinking);
      },
    });
    if (!report.cut) return { report, concise, retry: false };
    const failure = `The output limit was reached after ${thinkingWords} words of reasoning, before the report.`;
    return { report, concise, retry: true, failure };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return {
      concise,
      retry: (error as { name?: unknown }).name !== "AbortError",
      failure: boundedReason(error instanceof Error ? error.message : "model error"),
    };
  }
}

function textLength(report: SynthesizedReport): number {
  return removeArtifactMarkers(report.markdown).trim().length;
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
        ...withCitationTokens(
          finding,
          finding.citationTokens.filter((token) => known.has(token)),
        ),
        text: removeUnknownCitationTokens(finding.text, known),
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

function withUncitedNote(
  markdown: string,
  uncited: readonly { title: string }[],
  labels: ResearchLabels,
): string {
  return uncited.length > 0
    ? `${markdown}\n\n> ${label(labels, "uncitedFindings", {
        topics: uncited.map((branch) => literalMarkdown(branch.title)).join(", "),
      })}`
    : markdown;
}

/**
 * Appends the topics whose findings were shortened in storage or in the synthesis request.
 */
function withShortenedNote(
  markdown: string,
  findings: readonly ReportFinding[],
  share: number,
  labels: ResearchLabels,
): string {
  const topics = findings
    .filter(
      (finding) => (finding.omittedChars ?? 0) + findingExcerpt(finding.text, share).omitted > 0,
    )
    .map((finding) => literalMarkdown(finding.title));
  return topics.length > 0
    ? `${markdown}\n\n> ${label(labels, "shortenedFindings", { topics: topics.join(", ") })}`
    : markdown;
}
