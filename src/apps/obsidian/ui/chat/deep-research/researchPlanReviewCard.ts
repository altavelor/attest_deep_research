import {
  sendsIndexResultsToWeb,
  type PlanReviewChoice,
  type ProposedStep,
  type ResearchPlan,
  type ResearchState,
  type ResearchTurnInput,
} from "@core/research/deepResearch";
import { markVerbatim } from "../verbatimRegion";
import type { ResearchCardContext } from "./researchCardContext";
import { cancelAction, renderActions } from "./researchCardActions";
import { branchTitles, handoffNote, renderHandoffWarning } from "./researchPlanView";

/**
 * Renders the pending proposal of a plan review, each added step and cancellation with a checkbox and
 * every proposal text as plain text. The unchecked items are kept per decision in the view, and one
 * decision applies the checked changes or rejects them all.
 */
export function renderPlanReview(
  parentEl: HTMLElement,
  state: ResearchState,
  context: ResearchCardContext,
): void {
  const { t } = context;
  const plan = state.plan!;
  const { add, cancel } = state.review!.proposal!;
  const { decisionId } = state.pending!;
  const excluded = uncheckedItems(context, decisionId);
  const reviewEl = parentEl.createDiv({ cls: "attest-research-review" });
  markVerbatim(reviewEl);
  reviewEl.createDiv({
    cls: "attest-research-card__title",
    text: t("chat.deepResearch.review.title"),
  });
  reviewEl.createDiv({
    cls: "attest-research-card__notice",
    text: t("chat.deepResearch.review.intro"),
  });
  if (add.length > 0) {
    const listEl = renderGroup(reviewEl, t("chat.deepResearch.review.steps"));
    for (const step of add) {
      const { branchId, title } = step.branch;
      renderStep(renderChoice(listEl, branchId, title, excluded), plan, step, context);
    }
  }
  if (cancel.length > 0) {
    const listEl = renderGroup(reviewEl, t("chat.deepResearch.review.cancellations"));
    for (const { branchId, reason } of cancel) {
      const title = t("chat.deepResearch.review.cancelBranch", {
        title: branchTitles(plan, [branchId]),
      });
      const itemEl = renderChoice(listEl, branchId, title, excluded);
      renderNote(itemEl, t("chat.deepResearch.review.reason", { reason }));
    }
  }
  const checked = (ids: readonly string[]): string[] => ids.filter((id) => !excluded.has(id));
  const decide = (payload: PlanReviewChoice): ResearchTurnInput => ({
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
      label: t("chat.deepResearch.review.action.apply"),
      turnLabel: t("chat.deepResearch.review.turn.apply"),
      input: () =>
        decide({
          add: checked(add.map((step) => step.branch.branchId)),
          cancel: checked(cancel.map((entry) => entry.branchId)),
        }),
      primary: true,
    },
    {
      label: t("chat.deepResearch.review.action.reject"),
      turnLabel: t("chat.deepResearch.review.turn.reject"),
      input: decide({ add: [], cancel: [] }),
    },
    cancelAction(state, t),
  ]);
}

/** Returns the unchecked items of a pending decision, which the view keeps across redraws. */
export function uncheckedItems(context: ResearchCardContext, decisionId: string): Set<string> {
  const excluded = context.reviewExclusions.get(decisionId) ?? new Set<string>();
  context.reviewExclusions.set(decisionId, excluded);
  return excluded;
}

function renderGroup(parentEl: HTMLElement, heading: string): HTMLElement {
  parentEl.createDiv({ cls: "attest-research-review__heading", text: heading });
  return parentEl.createEl("ul", { cls: "attest-research-review__items" });
}

/** Adds a list item headed by a checkbox that records in the excluded set whether it is unchecked. */
export function renderChoice(
  listEl: HTMLElement,
  id: string,
  title: string,
  excluded: Set<string>,
): HTMLElement {
  const itemEl = listEl.createEl("li", { cls: "attest-research-review__item" });
  const labelEl = itemEl.createEl("label", { cls: "attest-research-review__choice" });
  const box = labelEl.createEl("input", { attr: { type: "checkbox" } });
  box.checked = !excluded.has(id);
  labelEl.createSpan({ cls: "attest-research-card__branch-title", text: title });
  box.addEventListener("change", () => {
    if (box.checked) excluded.delete(id);
    else excluded.add(id);
  });
  return itemEl;
}

function renderStep(
  itemEl: HTMLElement,
  plan: ResearchPlan,
  step: ProposedStep,
  { t, showBranchScope }: ResearchCardContext,
): void {
  const { branch, evidence } = step;
  if (step.mayCarryNotes || sendsIndexResultsToWeb(plan, branch)) renderHandoffWarning(itemEl, t);
  const receives = handoffNote(plan, branch, t);
  if (receives) renderNote(itemEl, receives);
  itemEl.createDiv({ cls: "attest-research-card__branch-task", text: branch.task });
  if (branch.expectedOutput) {
    renderNote(
      itemEl,
      t("chat.deepResearch.review.expectedOutput", { output: branch.expectedOutput }),
    );
  }
  renderNote(itemEl, t("chat.deepResearch.review.reason", { reason: step.reason }));
  renderNote(
    itemEl,
    t("chat.deepResearch.review.basedOn", { branch: branchTitles(plan, [evidence.branchId]) }),
  );
  itemEl.createDiv({ cls: "attest-research-review__claim", text: evidence.claim });
  itemEl.createEl("blockquote", { cls: "attest-research-review__quote", text: evidence.quote });
  if (evidence.sites.length > 0) {
    renderNote(itemEl, t("chat.deepResearch.review.sites", { sites: evidence.sites.join(", ") }));
  }
  if (showBranchScope !== false) {
    renderNote(itemEl, t(`chat.deepResearch.review.scope.${branch.sourceScope}`));
  }
}

/** Adds a muted line of plain text to a proposal item. */
export function renderNote(itemEl: HTMLElement, text: string): void {
  itemEl.createDiv({ cls: "attest-research-card__branch-notes", text });
}
