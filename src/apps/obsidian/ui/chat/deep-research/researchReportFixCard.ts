import type { Translate } from "@adapters/i18n";
import {
  REPORT_REVIEW_LIMITS,
  fixNeedsApproval,
  type ProposedFix,
  type ReportRemark,
  type ReportReviewChoice,
  type ResearchState,
  type ResearchTurnInput,
} from "@core/research/deepResearch";
import { renderFoldedMarkup } from "../safeMarkupView";
import { markVerbatim } from "../verbatimRegion";
import type { ResearchCardContext } from "./researchCardContext";
import { cancelAction, renderActions } from "./researchCardActions";
import { renderChoice, renderNote, uncheckedItems } from "./researchPlanReviewCard";
import { branchTitles, renderHandoffWarning } from "./researchPlanView";

const DRAFT_PREVIEW_CHARS = 600;

/**
 * Renders the fixes a report review proposes, each with a checkbox, then the remarks fixed in the
 * text and the folded draft, all as plain text. The unchecked fixes are kept per decision in the
 * view, and one decision runs the checked ones or skips them all.
 */
export function renderReportFixes(
  parentEl: HTMLElement,
  state: ResearchState,
  context: ResearchCardContext,
): void {
  const { t } = context;
  const plan = state.plan!;
  const review = state.reportReview!;
  const { remarks, proposal } = review.rounds.at(-1)!;
  const { decisionId } = state.pending!;
  const excluded = uncheckedItems(context, decisionId);
  const reviewEl = parentEl.createDiv({ cls: "attest-research-review attest-research-fixes" });
  markVerbatim(reviewEl);
  reviewEl.createDiv({
    cls: "attest-research-card__title",
    text: t("chat.deepResearch.fixes.title", {
      round: review.rounds.length,
      rounds: REPORT_REVIEW_LIMITS[plan.preset].rounds,
    }),
  });
  const listEl = reviewEl.createEl("ul", { cls: "attest-research-review__items" });
  for (const fix of proposal!) {
    const itemEl = renderChoice(listEl, fix.branch.branchId, fix.branch.title, excluded);
    const remark = remarks.find((entry) => entry.remarkId === fix.remarkId)!;
    renderFix(itemEl, state, fix, remark, context);
  }
  renderTextRemarks(
    reviewEl,
    remarks.filter((remark) => remark.needs === "rewrite"),
    t,
  );
  reviewEl.createDiv({
    cls: "attest-research-review__heading",
    text: t("chat.deepResearch.fixes.draft"),
  });
  renderFoldedMarkup(
    reviewEl,
    review.draft,
    DRAFT_PREVIEW_CHARS,
    t("chat.deepResearch.progress.show"),
    t,
  );
  const decide = (payload: ReportReviewChoice): ResearchTurnInput => ({
    type: "decision",
    decision: {
      researchId: state.researchId,
      decisionId,
      expectedRevision: state.revision,
      payload,
    },
  });
  renderActions(reviewEl, state, context, [
    {
      label: t("chat.deepResearch.fixes.action.run"),
      turnLabel: t("chat.deepResearch.fixes.turn.run"),
      input: () =>
        decide({
          items: proposal!.map((fix) => fix.branch.branchId).filter((id) => !excluded.has(id)),
        }),
      primary: true,
    },
    {
      label: t("chat.deepResearch.fixes.action.skip"),
      turnLabel: t("chat.deepResearch.fixes.turn.skip"),
      input: decide({ items: [] }),
    },
    cancelAction(state, t),
  ]);
}

/** Adds the details of a fix, warning about notes by the stored flag or by what the research holds. */
function renderFix(
  itemEl: HTMLElement,
  state: ResearchState,
  { branch, needsApproval }: ProposedFix,
  remark: ReportRemark,
  { t, showBranchScope }: ResearchCardContext,
): void {
  const plan = state.plan!;
  if (needsApproval || fixNeedsApproval(plan, state.executions, branch)) {
    renderHandoffWarning(itemEl, t);
  }
  itemEl.createDiv({
    cls: "attest-research-card__branch-task attest-research-fixes__task",
    text: branch.task,
  });
  if (remark.quote) {
    itemEl.createEl("blockquote", { cls: "attest-research-review__quote", text: remark.quote });
  }
  renderNote(itemEl, remark.problem);
  renderNote(
    itemEl,
    t("chat.deepResearch.fixes.agent", { branch: branchTitles(plan, branch.dependsOn) }),
  );
  if (showBranchScope !== false) {
    renderNote(itemEl, t(`chat.deepResearch.review.scope.${branch.sourceScope}`));
  }
}

function renderTextRemarks(
  reviewEl: HTMLElement,
  remarks: readonly ReportRemark[],
  t: Translate,
): void {
  if (remarks.length === 0) return;
  reviewEl.createDiv({
    cls: "attest-research-review__heading",
    text: t("chat.deepResearch.fixes.textList"),
  });
  const listEl = reviewEl.createEl("ul", { cls: "attest-research-fixes__remarks" });
  for (const { problem } of remarks) listEl.createEl("li", { text: problem });
}
