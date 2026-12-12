import type { AnswerArtifact } from "@core/media";
import {
  boundedReason,
  hypothesesSection,
  MAX_REPORT_DRAFT_CHARS,
  REPORT_REVIEW_LIMITS,
  reportDecision,
  reportScale,
  sourcesFound,
  stopReasonOf,
  type ReportDecision,
  type ResearchPreset,
  type ResearchReport,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ReportDraft } from "./ReportSynthesisService";
import type { ResearchActivityReporter } from "./researchActivityReporter";
import { runReportReview, type ReportReviewOutcome } from "./researchReportReview";
import type { ResearchRunDeps, ResearchRunResult } from "./researchRun";
import type { TurnScope } from "./researchTurnScope";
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

export interface ReportTurn {
  deps: ResearchRunDeps;
  scope: TurnScope;
  activity: ResearchActivityReporter;
  state(): ResearchState;
  commit(patch: Partial<ResearchState>): Promise<ResearchState>;
}

/**
 * Writes, reviews and publishes the report from what the research collected and stores it as the
 * end of the research, or stores the failure of a research without a completed branch. A review
 * that waits for the user or added plan branches publishes nothing, the latter returning the state
 * to run again from.
 */
export async function writeReport(
  turn: ReportTurn,
  stopped?: { reason: string },
): Promise<ResearchRunResult> {
  const { commit } = turn;
  const { phase } = turn.state();
  if (phase !== "synthesizing" && phase !== "reviewing") await commit({ phase: "synthesizing" });
  const writingNow = (): ReportWritingInput => reportWriting(turn, stopped);
  const decision = decisionOf(writingNow());
  if (decision.kind === "failed") {
    const state = await commit({ phase: "failed", terminalReason: boundedReason(decision.reason) });
    return { state, report: null };
  }
  const reviewed = await reviewedDraft(turn, writingNow, stopped !== undefined);
  if (reviewed === "paused") return { state: turn.state(), report: null };
  if ("restart" in reviewed) {
    return { state: reviewed.restart, report: null, restart: reviewed.restart };
  }
  const writing = writingNow();
  return publishReport(turn, writing, decisionOf(writing) as WrittenDecision, reviewed);
}

type WrittenDecision = Extract<ReportDecision, { kind: "report" }>;

/** Reads what the report is written from out of the research as it stands now. */
function reportWriting(turn: ReportTurn, stopped?: { reason: string }): ReportWritingInput {
  const { deps, activity } = turn;
  const { owner } = turn.scope.phase;
  const { question, plan, executions, discovery } = turn.state();
  const budget = owner.snapshot();
  return {
    question,
    plan: plan!,
    executions,
    discovery: discovery ?? null,
    stopReason: stopped?.reason ?? stopReasonOf(budget, deps.labels),
    stoppedEarly: stopped !== undefined || budget.closed !== null,
    labels: deps.labels,
    synthesis: deps.synthesis,
    spendRound: () => owner.spendFinalization(1),
    now: deps.now(),
    imagesAvailable: deps.findReportImages !== undefined,
    ...(deps.resolveEvidence ? { resolveEvidence: deps.resolveEvidence } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
    onText: (text, thinking) => activity.writing(text, thinking),
  };
}

function decisionOf({ plan, executions, stopReason, labels }: ReportWritingInput): ReportDecision {
  return reportDecision(plan, executions, stopReason, labels);
}

/** Publishes a draft as the report of the research and stores the research as completed. */
async function publishReport(
  turn: ReportTurn,
  writing: ReportWritingInput,
  decision: WrittenDecision,
  result: ReportDraftResult,
): Promise<ResearchRunResult> {
  const { deps, commit } = turn;
  const { owner } = turn.scope.phase;
  const { plan, stopReason } = writing;
  const current = turn.state();
  const written = publishReportDraft(writing, result);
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
 * Returns the draft to publish, "paused" when the review waits for the user, or the state to run
 * again from when it added branches. A new draft is stored for review when it can be reviewed and
 * the user did not ask for the report now, and a stored one is reviewed to its end first.
 */
async function reviewedDraft(
  turn: ReportTurn,
  writingNow: () => ReportWritingInput,
  reportNow: boolean,
): Promise<ReportDraftResult | Exclude<ReportReviewOutcome, "done">> {
  const { deps, scope, activity, commit } = turn;
  const { owner } = scope.phase;
  const writing = writingNow();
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
    const outcome = await runReportReview({
      state: turn.state,
      commit,
      owner,
      scope,
      service,
      get request() {
        return { ...reportSynthesisInput(writingNow()), ...(concise ? { concise } : {}) };
      },
      mode: () => deps.planReview?.mode() ?? "strict",
      ...(deps.signal ? { signal: deps.signal } : {}),
      onStep: (step) => activity.step("review", step),
      ...(deps.observeReview ? { observe: deps.observeReview } : {}),
      createId: deps.createId,
    });
    if (outcome !== "done") return outcome;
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
