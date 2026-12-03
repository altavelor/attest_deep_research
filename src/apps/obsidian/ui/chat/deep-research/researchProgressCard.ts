import type { ResearchPlan, ResearchState } from "@core/research/deepResearch";
import type { ResearchCardContext } from "./researchCardContext";
import { cancelAction, renderActions, type CardAction } from "./researchCardActions";
import { renderBranchProgress } from "./researchBranchProgress";
import { renderPlanReview } from "./researchPlanReviewCard";
import { renderStageProgress } from "./researchStageProgress";

/**
 * Renders the progress of an approved research: the branch progress block while the gather wave
 * runs, then the stages that follow it. While no turn runs, a pending plan review offers its
 * proposal, an old plan its three stale-plan choices, and any other research Continue and Cancel.
 */
export function renderProgress(
  cardEl: HTMLElement,
  state: ResearchState,
  plan: ResearchPlan,
  context: ResearchCardContext,
): void {
  const { t } = context;
  if (state.phase === "gathering") renderBranchProgress(cardEl, state, plan, context);
  else renderStageProgress(cardEl, state, plan, context);
  if (context.running || state.pending?.kind === "observation") return;
  if (state.pending?.kind === "plan-review") {
    renderPlanReview(cardEl, state, context);
    return;
  }
  if (state.pending?.kind === "stale-plan") {
    renderStaleChoices(cardEl, state, context);
    return;
  }
  cardEl.createDiv({ cls: "attest-research-card__notice", text: t("chat.deepResearch.paused") });
  renderActions(cardEl, state, context, [
    {
      label: t("chat.deepResearch.action.continue"),
      turnLabel: t("chat.deepResearch.turn.continue"),
      input: { type: "continue", researchId: state.researchId },
      primary: true,
    },
    cancelAction(state, t),
  ]);
}

function renderStaleChoices(
  cardEl: HTMLElement,
  state: ResearchState,
  context: ResearchCardContext,
): void {
  const { t } = context;
  cardEl.createDiv({ cls: "attest-research-card__notice", text: t("chat.deepResearch.stale") });
  const decide = (action: "continue" | "replan" | "cancel", label: string): CardAction => ({
    label,
    turnLabel: label,
    input: {
      type: "decision",
      decision: {
        researchId: state.researchId,
        decisionId: state.pending!.decisionId,
        expectedRevision: state.revision,
        payload: { action },
      },
    },
    primary: action === "continue",
  });
  renderActions(cardEl, state, context, [
    decide("continue", t("chat.deepResearch.action.continueAnyway")),
    decide("replan", t("chat.deepResearch.action.replan")),
    decide("cancel", t("chat.deepResearch.action.cancel")),
  ]);
}
