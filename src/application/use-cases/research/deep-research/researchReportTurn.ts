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
  type ResearchPreset,
  type ResearchReport,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ReportDraft } from "./ReportSynthesisService";
import type { ResearchActivityReporter } from "./researchActivityReporter";
import { runReportReview } from "./researchReportReview";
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
 * end of the research, or stores the failure of a research without a completed branch.
 */
export async function writeReport(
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
