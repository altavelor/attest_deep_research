import type { AnswerArtifact, ImageGalleryArtifact } from "@core/media";
import type { RetrievedChunk } from "@core/model";
import {
  boundDiscovery,
  boundedReason,
  hypothesesSection,
  MAX_REPORT_DRAFT_CHARS,
  REPORT_REVIEW_LIMITS,
  isPlanStale,
  openWorks,
  reportDecision,
  reportScale,
  sourcesFound,
  resumeExecutions,
  withoutStaleRunRefs,
  stopReasonOf,
  type ResearchActivity,
  type ReportImageRequest,
  type ResearchPlanMode,
  type ResearchPreset,
  type ResearchReport,
  type ResearchLabels,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ResearchStatePort } from "@application/ports/researchState";
import { redactSensitiveText } from "@shared";
import type { BranchRunner } from "./branchRunner";
import type { ReportReviewService } from "./ReportReviewService";
import type { ReportDraft, ReportSynthesisService } from "./ReportSynthesisService";
import { runReportReview } from "./researchReportReview";
import type { AttachedResearchBudget } from "./ResearchScopeRouter";
import { runSchedulingPhase } from "./researchScheduling";
import { openTurnScope, type TurnScope } from "./researchTurnScope";
import {
  citedSourceCount,
  publishReportDraft,
  reportSynthesisInput,
  withMissingNote,
  writeReportDraft,
  type ReportDraftResult,
  type ReportWritingInput,
} from "./researchReportWriting";
import { removeUnknownCitationTokens } from "../strategies/citations";
import { isAbort } from "./strategyHelpers";
import { researchResumeEntry } from "./researchResume";
import { ResearchActivityReporter } from "./researchActivityReporter";
import { gatherUnderReview, gathersUnderReview, turnBudget } from "./researchPlanReview";
import type { ResearchReviewService } from "./ResearchReviewService";

export interface ResearchModelCallOptions {
  resolveEvidence(tokens: readonly string[]): RetrievedChunk[];
  spendRound(): boolean;
  signal: AbortSignal;
}

export interface ResearchRunDeps {
  port: ResearchStatePort;
  runner: BranchRunner;
  subAgents?: ResearchRunSubAgents;
  parallelRequests?: boolean;
  synthesis: ReportSynthesisService;
  createReportReview?(options: ResearchModelCallOptions): ReportReviewService;
  labels: ResearchLabels;
  planReview?: ResearchRunPlanReview;
  planReviewAnswered?: true;
  reportNow?: true;
  signal?: AbortSignal;
  resolveEvidence?(revisionIds: readonly string[]): RetrievedChunk[];
  findReportImages?(
    requests: readonly ReportImageRequest[],
    signal?: AbortSignal,
  ): Promise<ImageGalleryArtifact | null>;
  finalizeReport?(markdown: string, artifacts: readonly AnswerArtifact[]): string;
  now(): Date;
  setTimer(delayMs: number, callback: () => void): () => void;
  createId(prefix: string): string;
  onState(state: ResearchState): void;
  onStatus(message: string): void;
  onActivity?(activity: ResearchActivity): void;
}

export interface ResearchRunSubAgents {
  attach(port: AttachedResearchBudget): () => void;
  createRunner(sessionOf: (branchId: string) => string | null): BranchRunner;
}

export interface ResearchRunPlanReview {
  mode(): ResearchPlanMode;
  createService(options: ResearchModelCallOptions): Pick<ResearchReviewService, "propose">;
}

export interface ResearchRunResult {
  state: ResearchState;
  report: ResearchReport | null;
  restart?: ResearchState;
}

/**
 * Executes an approved research from its last barrier to its end within one turn: it gathers every
 * unsettled work, pausing on a plan change a review proposes, then writes the report and reviews its
 * draft while finalization rounds remain. A user stop leaves the research at its last barrier;
 * `reportNow` publishes the stored draft, or writes one from what was collected, without a review.
 */
export async function runResearch(
  start: ResearchState,
  deps: ResearchRunDeps,
): Promise<ResearchRunResult> {
  const plan = start.plan!;
  const entry = researchResumeEntry(start);
  const underReview = gathersUnderReview(start, entry);
  const owner = turnBudget(plan, () => deps.now().getTime(), underReview);
  owner.open(start.budget);
  const activity = new ResearchActivityReporter(
    start.researchId,
    () => deps.now().getTime(),
    () => owner.snapshot(),
    (next) => deps.onActivity?.(next),
  );
  let current = start;
  const commit = async (patch: Partial<ResearchState>): Promise<ResearchState> => {
    const sessionByBranch = scope.permits.sessionByBranch();
    const next = withoutStaleRunRefs(
      {
        ...current,
        ...patch,
        ...(patch.discovery ? { discovery: boundDiscovery(patch.discovery) } : {}),
        revision: current.revision + 1,
        budget: owner.snapshot(),
        sessionByBranch,
        updatedAt: deps.now().toISOString(),
      },
      sessionByBranch,
    );
    await deps.port.commit(next, current.revision);
    current = next;
    deps.onState(next);
    return next;
  };
  const scope = openTurnScope(start, { ...deps, commit }, owner);
  const modelCalls = (spendRound: () => boolean): ResearchModelCallOptions => ({
    resolveEvidence: deps.resolveEvidence ?? (() => []),
    spendRound,
    signal: scope.phase.turnSignal,
  });
  const stopped = (): boolean => deps.signal?.aborted === true;
  const report: ReportTurn = { deps, scope, activity, state: () => current, commit };
  try {
    if (deps.reportNow) {
      const review = start.reportReview;
      await commit({
        ...(review
          ? { phase: "reviewing", reportReview: { ...review, done: true } }
          : { phase: "synthesizing" }),
        executions: resumeExecutions(start.executions),
        discovery: start.discovery && {
          ...start.discovery,
          executions: resumeExecutions(start.discovery.executions),
        },
      });
      return await writeReport(report, { reason: deps.labels.stopUser });
    }
    if (entry.synthesizing) {
      await commit({
        phase: entry.phase,
        pending: null,
        executions: resumeExecutions(start.executions),
      });
      return await writeReport(report);
    }
    try {
      if (stopped()) throw new DOMException("Research stopped", "AbortError");
      await commit({
        phase: entry.phase,
        pending: null,
        executions: resumeExecutions(start.executions),
      });
      if (deps.planReviewAnswered === true && isPlanStale(plan, deps.now().toISOString())) {
        const state = await commit({
          pending: {
            decisionId: deps.createId("decision"),
            kind: "stale-plan",
            artifactRevision: plan.revision,
          },
        });
        return { state, report: null };
      }
      if (underReview) {
        const paused = await gatherUnderReview({
          phase: scope.phase,
          state: () => current,
          commit,
          mode: () => deps.planReview?.mode() ?? "strict",
          propose: (state) =>
            deps.planReview!.createService(modelCalls(() => owner.spendReview())).propose(state),
          createId: deps.createId,
        });
        if (paused) return { state: paused, report: null };
      } else {
        await runSchedulingPhase({
          ...scope.phase,
          executions: current.executions,
          works: openWorks(current, redactSensitiveText),
        });
      }
      if (stopped()) throw new DOMException("Research stopped", "AbortError");
    } catch (error) {
      if (stopped() || !isAbort(error)) throw error;
    }
    if (stopped()) throw new DOMException("Research stopped", "AbortError");
    return await writeReport(report);
  } finally {
    scope.close();
  }
}

interface ReportTurn {
  deps: ResearchRunDeps;
  scope: TurnScope;
  activity: ResearchActivityReporter;
  state(): ResearchState;
  commit(patch: Partial<ResearchState>): Promise<ResearchState>;
}

async function writeReport(
  turn: ReportTurn,
  stopped?: { reason: string },
): Promise<ResearchRunResult> {
  const { deps, activity, commit } = turn;
  const { owner } = turn.scope.phase;
  const { phase } = turn.state();
  if (phase !== "synthesizing" && phase !== "reviewing") await commit({ phase: "synthesizing" });
  const current = turn.state();
  const plan = current.plan!;
  const budgetAtSynthesis = owner.snapshot();
  const stopReason = stopped?.reason ?? stopReasonOf(budgetAtSynthesis, deps.labels);
  const executions = current.executions;
  const decision = reportDecision(plan, executions, stopReason, deps.labels);
  if (decision.kind === "failed") {
    const state = await commit({ phase: "failed", terminalReason: boundedReason(decision.reason) });
    return { state, report: null };
  }
  const writing: ReportWritingInput = {
    question: current.question,
    plan,
    executions,
    discovery: current.discovery ?? null,
    stopReason,
    stoppedEarly: stopped !== undefined || budgetAtSynthesis.closed !== null,
    labels: deps.labels,
    synthesis: deps.synthesis,
    spendRound: () => owner.spendFinalization(1),
    now: deps.now(),
    imagesAvailable: deps.findReportImages !== undefined,
    ...(deps.resolveEvidence ? { resolveEvidence: deps.resolveEvidence } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
    onText: (text, thinking) => activity.writing(text, thinking),
  };
  const written = publishReportDraft(
    writing,
    await reviewedDraft(turn, writing, stopped !== undefined),
  );
  const { markdown, synthesized, summaryFailure } = written;
  const resolve = deps.resolveEvidence ?? (() => []);
  const hypotheses = synthesized
    ? ""
    : hypothesesSection(current.discovery, deps.labels, (text, allowed) =>
        removeUnknownCitationTokens(
          text,
          new Set([...allowed].filter((token) => resolve([token]).length > 0)),
        ),
      );
  const finalMarkdown = withMissingNote(
    hypotheses === "" ? markdown : `${markdown}\n\n${hypotheses}`,
    decision.missingBranches,
    plan,
    deps.labels,
  );
  const artifacts: AnswerArtifact[] = [...(written.charts ?? [])];
  if (deps.findReportImages && written.imageRequests?.length && !deps.signal?.aborted) {
    const gallery = await deps
      .findReportImages(written.imageRequests, deps.signal)
      .catch(() => null);
    if (gallery && !deps.signal?.aborted) artifacts.push(gallery);
  }
  const budget = owner.snapshot();
  const sourcesCited = citedSourceCount(finalMarkdown, deps.resolveEvidence);
  const report: ResearchReport = {
    reportId: deps.createId("report"),
    quality: decision.quality,
    markdown: deps.finalizeReport?.(finalMarkdown, artifacts) ?? finalMarkdown,
    completedBranches: decision.completedBranches,
    missingBranches: decision.missingBranches,
    stopReason,
    createdAt: deps.now().toISOString(),
    verification: null,
    scale: reportScale(plan, budget.activeMs),
    stats: {
      sourcesFound: sourcesFound(budget, sourcesCited),
      sourcesCited,
      documentsOpened: budget.diagnostics.fetches,
      removedCitations: written.removedCitations,
      uncitedBranches: written.uncitedBranches,
    },
    ...(summaryFailure !== undefined ? { summaryFailure } : {}),
  };
  const state = await commit({ phase: "completed", report });
  return { state, report };
}

/**
 * Returns the draft to publish. A new draft is stored for review when it can be reviewed and the
 * user did not ask for the report now, and a stored one is reviewed to its end first.
 */
async function reviewedDraft(
  turn: ReportTurn,
  writing: ReportWritingInput,
  reportNow: boolean,
): Promise<ReportDraftResult> {
  const { deps, scope, activity, commit } = turn;
  const { owner } = scope.phase;
  const service = deps.createReportReview?.({
    resolveEvidence: deps.resolveEvidence ?? (() => []),
    spendRound: writing.spendRound,
    signal: scope.phase.turnSignal,
  });
  if (!turn.state().reportReview) {
    deps.onStatus("Writing the research report…");
    activity.step("writing", { kind: "writing", words: 0, headings: [] });
    const result = await writeReportDraft(writing);
    if (reportNow || !service || !result.draft || !reviewable(writing.plan.preset, result.draft)) {
      return result;
    }
    const { concise } = result;
    await commit({
      phase: "reviewing",
      reportReview: { draft: result.draft.raw, concise, cut: false, rounds: [], done: false },
    });
  }
  if (service) {
    const { concise } = turn.state().reportReview!;
    await runReportReview({
      state: turn.state,
      commit,
      owner,
      scope,
      service,
      request: { ...reportSynthesisInput(writing), ...(concise ? { concise } : {}) },
      mode: () => deps.planReview?.mode() ?? "strict",
      ...(deps.signal ? { signal: deps.signal } : {}),
      onStep: (step) => activity.step("review", step),
      createId: deps.createId,
    });
  }
  const { draft, cut, concise } = turn.state().reportReview!;
  return { draft: { raw: draft, cut }, concise };
}

/** Tells whether a draft can be reviewed: the preset allows a round and the draft is whole and storable. */
function reviewable(preset: ResearchPreset, draft: ReportDraft): boolean {
  return (
    REPORT_REVIEW_LIMITS[preset].rounds > 0 &&
    !draft.cut &&
    draft.raw.length <= MAX_REPORT_DRAFT_CHARS
  );
}
