import {
  canReportFromCollected,
  type ResearchPlan,
  type ResearchState,
  type StalePlanDecisionPayload,
} from "@core/research/deepResearch";
import type { ResearchCardContext } from "./researchCardContext";
import { cancelAction, renderActions, type CardAction } from "./researchCardActions";
import { renderBranchProgress } from "./researchBranchProgress";
import { renderPlanReview } from "./researchPlanReviewCard";
import { renderReportFixes } from "./researchReportFixCard";
import { renderStageProgress } from "./researchStageProgress";

/**
 * Renders the progress of an approved research: the branch progress block while the gather wave
 * runs, then the stages that follow it. While no turn runs, a pending plan or report review offers
 * its proposal, an old plan its three stale-plan choices, a retired observation request the choice
 * to write the report or cancel, a failed report its reason with writing it again, and any other
 * research Continue and Cancel, with a report from collected results once a branch completed.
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
  if (context.running) return;
  if (state.pending?.kind === "observation") {
    renderRetiredObservation(cardEl, state, context);
    return;
  }
  if (state.pending?.kind === "plan-review") {
    renderPlanReview(cardEl, state, context);
    return;
  }
  if (state.pending?.kind === "report-review") {
    renderReportFixes(cardEl, state, context);
    return;
  }
  if (state.pending?.kind === "stale-plan") {
    renderStaleChoices(cardEl, state, plan, context);
    return;
  }
  const failure = state.phase === "synthesizing" ? state.reportFailure : undefined;
  const rewrite = failure === undefined ? null : t("chat.deepResearch.action.rewrite");
  cardEl.createDiv({
    cls: "attest-research-card__notice",
    text:
      failure === undefined
        ? t("chat.deepResearch.paused")
        : t("chat.deepResearch.unwritten", { reason: failure }),
  });
  renderActions(cardEl, state, context, [
    {
      label: rewrite ?? t("chat.deepResearch.action.continue"),
      turnLabel: rewrite ?? t("chat.deepResearch.turn.continue"),
      input: { type: "continue", researchId: state.researchId },
      primary: true,
    },
    ...(canReportFromCollected(state)
      ? [
          {
            label: t("chat.deepResearch.action.reportNow"),
            turnLabel: t("chat.deepResearch.turn.reportNow"),
            input: { type: "report" as const, researchId: state.researchId },
          },
        ]
      : []),
    cancelAction(state, t),
  ]);
}

function renderRetiredObservation(
  cardEl: HTMLElement,
  state: ResearchState,
  context: ResearchCardContext,
): void {
  const { t } = context;
  cardEl.createDiv({
    cls: "attest-research-card__notice",
    text: t("chat.deepResearch.observation.retired"),
  });
  renderActions(cardEl, state, context, [
    {
      label: t("chat.deepResearch.action.reportNow"),
      turnLabel: t("chat.deepResearch.turn.reportNow"),
      input: {
        type: "decision",
        decision: {
          researchId: state.researchId,
          decisionId: state.pending!.decisionId,
          expectedRevision: state.revision,
          payload: { action: "skip-observations", testId: state.pending!.subjectId },
        },
      },
      primary: true,
    },
    cancelAction(state, t),
  ]);
}

function renderStaleChoices(
  cardEl: HTMLElement,
  state: ResearchState,
  plan: ResearchPlan,
  context: ResearchCardContext,
): void {
  const { t, onRegeneratePlan } = context;
  cardEl.createDiv({ cls: "attest-research-card__notice", text: t("chat.deepResearch.stale") });
  const decide = (
    payload: StalePlanDecisionPayload,
    label: string,
    turnLabel = label,
  ): CardAction => ({
    label,
    turnLabel,
    input: {
      type: "decision",
      decision: {
        researchId: state.researchId,
        decisionId: state.pending!.decisionId,
        expectedRevision: state.revision,
        payload,
      },
    },
    primary: payload.action === "continue",
  });
  const replan = t("chat.deepResearch.action.replan");
  renderActions(cardEl, state, context, [
    decide({ action: "continue" }, t("chat.deepResearch.action.continueAnyway")),
    ...(onRegeneratePlan
      ? [
          {
            label: replan,
            open: (send: (action: CardAction) => void) =>
              onRegeneratePlan({
                researchId: state.researchId,
                planRevision: plan.revision,
                kind: "stale-plan",
                send: (instruction, preset) =>
                  send(
                    decide(
                      { action: "replan", instruction, preset },
                      replan,
                      instruction
                        ? t("chat.deepResearch.turn.regenerateWith", { instruction })
                        : replan,
                    ),
                  ),
              }),
          },
        ]
      : []),
    decide({ action: "cancel" }, t("chat.deepResearch.action.cancel")),
  ]);
}
