import type { ReviewCallDiagnostic } from "@core/diagnostics";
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
import { keepConsistent } from "./researchReportConsistency";
import { skippedReviewCall } from "./reviewCallSkipped";
import type { ReportSynthesisInput } from "./ReportSynthesisService";
import { addReportFixes, runReportFixes, type ReportFixOutcome } from "./researchReportFixes";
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
  observe?(call: ReviewCallDiagnostic): void;
  createId(prefix: string): string;
}

export type ReportReviewOutcome = "done" | ReportFixOutcome;

/**
 * Reviews and revises the stored draft until the reviewer has no remark, a call yields nothing, no
 * finalization round remains, the preset's rounds are used up or the user declined a round's fixes.
 * A round stored without its revision, even the last one allowed, is revised after its branches ran.
 * A new round that proposes fixes pauses the run, and one that adds branches to the plan ends it with
 * the state to start again from.
 */
export async function runReportReview(deps: ReportReviewDeps): Promise<ReportReviewOutcome> {
  const { preset } = deps.state().plan!;
  for (;;) {
    const review = deps.state().reportReview!;
    if (review.done) return "done";
    const last = review.rounds.at(-1);
    if (last && !last.revised) {
      await runReportFixes(deps, last);
      await reviseDraft(deps, deps.state().reportReview!, last);
    } else if (!reportReviewDue(preset, review)) {
      return "done";
    } else if (await reviewDraft(deps, review)) {
      const outcome = await addReportFixes(deps);
      if (outcome) return outcome;
    }
  }
}

/**
 * Stores the reviewer's remarks as a new round and returns true, or ends the review and returns
 * false when there is no remark to act on. A readable reply, empty or not, counts as an asked review.
 */
async function reviewDraft(deps: ReportReviewDeps, review: ResearchReportReview): Promise<boolean> {
  const number = review.rounds.length + 1;
  const remarks = deps.owner.spendFinalization(1)
    ? await askReviewer(deps, review, number)
    : skippedReviewCall(deps, "review", number);
  const asked = remarks === null ? {} : { asked: (review.asked ?? 0) + 1 };
  if (!remarks?.length) {
    await deps.commit({ reportReview: { ...review, ...asked, done: true } });
    return false;
  }
  const round = {
    remarks: remarks.map((remark) => ({ ...remark, remarkId: deps.createId("remark") })),
    revised: false,
  };
  await deps.commit({ reportReview: { ...review, ...asked, rounds: [...review.rounds, round] } });
  return true;
}

/**
 * Stores the revised draft, made consistent with its own revision; without one the old draft stays.
 * The review ends then, and also after the revision of a declined round.
 */
async function reviseDraft(
  deps: ReportReviewDeps,
  review: ResearchReportReview,
  round: ReportReviewRound,
): Promise<void> {
  const number = review.rounds.length;
  let draft: string | null = null;
  if (deps.owner.spendFinalization(1)) {
    deps.onStep({
      kind: "revising",
      round: number,
      rounds: allowedRounds(deps),
      remarks: round.remarks.length,
    });
    draft = await deps.service.revise(
      deps.request,
      splitReportSections(review.draft),
      round.remarks,
      number,
    );
    if (draft !== null) draft = await keepConsistent(deps, review.draft, draft, number);
  } else {
    skippedReviewCall(deps, "revision", number);
  }
  const rounds = [...review.rounds.slice(0, -1), { ...round, revised: true }];
  await deps.commit({
    reportReview: {
      ...review,
      rounds,
      ...(draft === null ? {} : { draft }),
      ...(draft === null || round.declined ? { done: true } : {}),
    },
  });
}

function askReviewer(
  deps: ReportReviewDeps,
  review: ResearchReportReview,
  round: number,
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
    round,
    rounds: allowedRounds(deps),
  });
  return deps.service.review({
    round,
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
