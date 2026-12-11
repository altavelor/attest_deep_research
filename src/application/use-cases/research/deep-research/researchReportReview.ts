import {
  REPORT_REVIEW_LIMITS,
  reportReviewDue,
  sectionSignals,
  splitReportSections,
  type ReportRemark,
  type ReportReviewRound,
  type ResearchBudgetOwner,
  type ResearchPlanMode,
  type ResearchReportReview,
  type ResearchState,
  type ResearchStep,
} from "@core/research/deepResearch";
import type { ReportReviewService } from "./ReportReviewService";
import type { ReportSynthesisInput } from "./ReportSynthesisService";
import type { TurnScope } from "./researchTurnScope";

export interface ReportReviewDeps {
  state(): ResearchState;
  commit(patch: Partial<ResearchState>): Promise<ResearchState>;
  owner: ResearchBudgetOwner;
  scope: TurnScope;
  service: ReportReviewService;
  request: ReportSynthesisInput;
  mode(): ResearchPlanMode;
  signal?: AbortSignal;
  onStep(step: ResearchStep): void;
  createId(prefix: string): string;
}

export type ReportReviewOutcome = "done" | "paused" | { restart: ResearchState };

/**
 * Reviews and revises the stored draft until the reviewer has no remark, a call yields nothing, no
 * finalization round remains or the preset's rounds are used up, committing after each model call.
 * A round stored without its revision is revised first, also when it is the last one allowed.
 */
export async function runReportReview(deps: ReportReviewDeps): Promise<ReportReviewOutcome> {
  const { preset } = deps.state().plan!;
  for (;;) {
    const review = deps.state().reportReview!;
    if (review.done) return "done";
    const last = review.rounds.at(-1);
    if (last && !last.revised) await reviseDraft(deps, review, last);
    else if (reportReviewDue(preset, review)) await reviewDraft(deps, review);
    else return "done";
  }
}

/** Stores the reviewer's remarks as a new round, or ends the review when there is none to act on. */
async function reviewDraft(deps: ReportReviewDeps, review: ResearchReportReview): Promise<void> {
  const remarks = deps.owner.spendFinalization(1) ? await askReviewer(deps, review) : null;
  if (!remarks?.length) {
    await deps.commit({ reportReview: { ...review, done: true } });
    return;
  }
  const round = {
    remarks: remarks.map((remark) => ({ ...remark, remarkId: deps.createId("remark") })),
    revised: false,
  };
  await deps.commit({ reportReview: { ...review, rounds: [...review.rounds, round] } });
}

/** Stores the revised draft; without one the old draft stays and the review ends. */
async function reviseDraft(
  deps: ReportReviewDeps,
  review: ResearchReportReview,
  round: ReportReviewRound,
): Promise<void> {
  let draft: string | null = null;
  if (deps.owner.spendFinalization(1)) {
    deps.onStep({
      kind: "revising",
      round: review.rounds.length,
      rounds: allowedRounds(deps),
      remarks: round.remarks.length,
    });
    draft = await deps.service.revise(
      deps.request,
      splitReportSections(review.draft),
      round.remarks,
    );
  }
  const rounds = [...review.rounds.slice(0, -1), { ...round, revised: true }];
  await deps.commit({
    reportReview: { ...review, rounds, ...(draft === null ? { done: true } : { draft }) },
  });
}

function askReviewer(
  deps: ReportReviewDeps,
  review: ResearchReportReview,
): Promise<ReportRemark[] | null> {
  const { question, plan, executions } = deps.state();
  const sections = splitReportSections(review.draft);
  const unopened = new Set(
    executions.flatMap((execution) =>
      execution.state === "completed" ? (execution.finding?.unreadCitedTokens ?? []) : [],
    ),
  );
  deps.onStep({
    kind: "reviewing",
    round: review.rounds.length + 1,
    rounds: allowedRounds(deps),
  });
  return deps.service.review({
    question,
    objectives: plan!.objectives,
    sections,
    signals: sectionSignals(sections, unopened),
    earlier: review.rounds.flatMap((round) => round.remarks.map((remark) => remark.problem)),
    now: deps.request.now,
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
}

function allowedRounds(deps: ReportReviewDeps): number {
  return REPORT_REVIEW_LIMITS[deps.state().plan!.preset].rounds;
}
