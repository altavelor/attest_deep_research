import type { AnswerArtifact, ImageGalleryArtifact } from "@core/media";
import type { RetrievedChunk } from "@core/model";
import {
  budgetLimits,
  boundDiscovery,
  boundTestExecution,
  boundedReason,
  hypothesesSection,
  isPlanStale,
  openWorks,
  reportDecision,
  reportScale,
  sourcesFound,
  resumeExecutions,
  withoutStaleRunRefs,
  researchLanguageOf,
  stopReasonOf,
  waveSize,
  type ResearchActivity,
  type ReportImageRequest,
  type ResearchBudgetOwner,
  type ResearchPlanMode,
  type ResearchReport,
  type ResearchLabels,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ResearchStatePort } from "@application/ports/researchState";
import { redactSensitiveText } from "@shared";
import type { BranchRunner } from "./branchRunner";
import type { ReportSynthesisService } from "./ReportSynthesisService";
import { ResearchBudgetPermits } from "./ResearchBudgetPermits";
import type { AttachedResearchBudget } from "./ResearchScopeRouter";
import type { ResearchSchedulerRunners } from "./ResearchScheduler";
import { runSchedulingPhase } from "./researchScheduling";
import { citedSourceCount, withMissingNote, writeReportMarkdown } from "./researchReportWriting";
import { removeUnknownCitationTokens } from "../strategies/citations";
import type { ResearchDiscoveryService } from "./ResearchDiscoveryService";
import { runDiscoveryPhase } from "./researchDiscoveryPhase";
import { isAbort, suppliedObservation, type SuppliedObservation } from "./researchObservation";

export type { SuppliedObservation } from "./researchObservation";
import { researchResumeEntry } from "./researchResume";
import { ResearchActivityReporter } from "./researchActivityReporter";
import { gatherUnderReview, gathersUnderReview, turnBudget } from "./researchPlanReview";
import type { ResearchReviewService } from "./ResearchReviewService";

export interface ResearchDiscoveryFactoryOptions {
  resolveEvidence(tokens: readonly string[]): RetrievedChunk[];
  spendRound(): boolean;
  spendAssessmentRound?(): boolean;
  signal: AbortSignal;
}

export interface ResearchRunDeps {
  port: ResearchStatePort;
  runner: BranchRunner;
  subAgents?: ResearchRunSubAgents;
  parallelRequests?: boolean;
  synthesis: ReportSynthesisService;
  labels: ResearchLabels;
  createDiscovery?(options: ResearchDiscoveryFactoryOptions): ResearchDiscoveryService;
  planReview?: ResearchRunPlanReview;
  observation?: SuppliedObservation;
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
  createService(options: ResearchDiscoveryFactoryOptions): Pick<ResearchReviewService, "propose">;
}

export interface ResearchRunResult {
  state: ResearchState;
  report: ResearchReport | null;
  restart?: ResearchState;
}

/**
 * Executes an approved research from its last barrier to its end within one turn: it gathers every
 * unsettled work, pausing on a plan change a review proposes, looks for contradictions between the
 * findings with hypothesis tests, and writes the report while finalization rounds remain. A user stop
 * before the report is written leaves the research at its last barrier; `reportNow` writes it from
 * what was collected, as stopped by the user, without scheduling any work.
 */
export async function runResearch(
  start: ResearchState,
  deps: ResearchRunDeps,
): Promise<ResearchRunResult> {
  const plan = start.plan!;
  const limits = budgetLimits(plan);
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
  const turn = new AbortController();
  const permits = new ResearchBudgetPermits({
    researchId: start.researchId,
    owner,
    sessionCeiling: limits.childSessions,
    sessionByBranch: start.sessionByBranch,
    now: deps.now,
  });
  let current = start;
  const commit = async (patch: Partial<ResearchState>): Promise<ResearchState> => {
    const sessionByBranch = permits.sessionByBranch();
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
  const modelCalls = (spendRound: () => boolean): ResearchDiscoveryFactoryOptions => ({
    resolveEvidence: deps.resolveEvidence ?? (() => []),
    spendRound,
    signal: turn.signal,
  });
  const discovery = deps.createDiscovery?.({
    ...modelCalls(() => owner.spendDiscovery(1)),
    spendAssessmentRound: () => owner.spendAssessment(),
  });
  if (entry.synthesizing) {
    await commit({ pending: null, executions: resumeExecutions(start.executions) });
    return writeReport(start, current, owner, deps, commit, activity);
  }
  if (deps.reportNow) {
    await commit({
      phase: "synthesizing",
      executions: resumeExecutions(start.executions),
      discovery: start.discovery && {
        ...start.discovery,
        executions: resumeExecutions(start.discovery.executions),
      },
    });
    return writeReport(start, current, owner, deps, commit, activity, {
      reason: deps.labels.stopUser,
    });
  }

  const stopTurn = (): void => turn.abort(deps.signal?.reason);
  deps.signal?.addEventListener("abort", stopTurn);
  const detach = deps.subAgents?.attach(permits);
  const subAgent = deps.subAgents?.createRunner(
    (branchId) => permits.sessionByBranch()[branchId] ?? null,
  );
  const runners: ResearchSchedulerRunners = {
    main: deps.runner,
    ...(subAgent ? { subAgent } : {}),
    releaseSession: (branchId) => permits.releaseSession(branchId),
  };
  const phase = {
    language: researchLanguageOf(start),
    labels: deps.labels,
    owner,
    runners,
    waveSize: waveSize(plan.limits, deps.parallelRequests === true),
    turnSignal: turn.signal,
    setTimer: deps.setTimer,
    onStatus: deps.onStatus,
  };
  const stopped = (): boolean => deps.signal?.aborted === true;
  try {
    if (stopped()) throw new DOMException("Research stopped", "AbortError");
    const observed =
      deps.observation && discovery && start.discovery
        ? await suppliedObservation(start, deps.observation, discovery, stopped)
        : start.discovery;
    await commit({
      phase: entry.phase,
      pending: null,
      executions: resumeExecutions(start.executions),
      discovery: observed,
    });
    const answered = deps.observation !== undefined || deps.planReviewAnswered === true;
    if (answered && isPlanStale(plan, deps.now().toISOString())) {
      const state = await commit({
        pending: {
          decisionId: deps.createId("decision"),
          kind: "stale-plan",
          artifactRevision: plan.revision,
        },
      });
      return { state, report: null };
    }
    const gathering = {
      ...phase,
      plan,
      barrier: async (next: ResearchState["executions"]) =>
        void (await commit({ executions: next })),
    };
    if (underReview) {
      const paused = await gatherUnderReview({
        phase: gathering,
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
        ...gathering,
        executions: current.executions,
        works: openWorks(current, redactSensitiveText),
      });
    }
    if (stopped()) throw new DOMException("Research stopped", "AbortError");
    if (discovery && !turn.signal.aborted) {
      deps.onStatus("Testing hypotheses…");
      const testPlan = {
        ...plan,
        branches: plan.branches.map((branch) => ({ ...branch, dependsOn: [] })),
      };
      const result = await runDiscoveryPhase({
        question: start.question,
        plan,
        gathered: current.executions,
        discovery: current.discovery,
        service: discovery,
        runTests: async (executions, works) =>
          (
            await runSchedulingPhase({
              ...phase,
              plan: testPlan,
              executions,
              works,
              barrier: async (next) =>
                void (await commit({
                  discovery: {
                    ...current.discovery!,
                    executions: next.map(boundTestExecution),
                  },
                })),
            })
          ).executions.map(boundTestExecution),
        commit: async (next) => void (await commit({ phase: "discovering", discovery: next })),
        budgetClosed: () => owner.snapshot().closed !== null,
        freeAttempts: () => owner.freeAttempts(),
        aborted: () => turn.signal.aborted,
        onStep: (step) => activity.step("hypotheses", step),
      });
      if (stopped()) throw new DOMException("Research stopped", "AbortError");
      if (result.decision === "await-observation") {
        const test = result.discovery.tests.find((entry) => entry.status === "awaiting-input")!;
        const state = await commit({
          phase: "awaiting-observation",
          pending: {
            decisionId: deps.createId("decision"),
            kind: "observation",
            artifactRevision: test.hypothesisRevision,
            subjectId: test.testId,
          },
        });
        return { state, report: null };
      }
    }
  } catch (error) {
    if (stopped() || !isAbort(error)) throw error;
  } finally {
    detach?.();
    deps.signal?.removeEventListener("abort", stopTurn);
  }
  if (stopped()) throw new DOMException("Research stopped", "AbortError");
  return writeReport(start, current, owner, deps, commit, activity);
}

async function writeReport(
  start: ResearchState,
  current: ResearchState,
  owner: ResearchBudgetOwner,
  deps: ResearchRunDeps,
  commit: (patch: Partial<ResearchState>) => Promise<ResearchState>,
  activity: ResearchActivityReporter,
  stopped?: { reason: string },
): Promise<ResearchRunResult> {
  const plan = start.plan!;
  if (current.phase !== "synthesizing") await commit({ phase: "synthesizing" });
  const budgetAtSynthesis = owner.snapshot();
  const stopReason = stopped?.reason ?? stopReasonOf(budgetAtSynthesis, deps.labels);
  const executions = current.executions;
  const decision = reportDecision(plan, executions, stopReason, deps.labels);
  if (decision.kind === "failed") {
    const state = await commit({ phase: "failed", terminalReason: boundedReason(decision.reason) });
    return { state, report: null };
  }
  deps.onStatus("Writing the research report…");
  activity.step("writing", { kind: "writing", words: 0, headings: [] });
  const written = await writeReportMarkdown({
    question: start.question,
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
  });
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
