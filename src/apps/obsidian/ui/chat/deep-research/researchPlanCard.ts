import {
  isResearchId,
  isRevision,
  type ResearchArtifactReference,
  type ResearchPlan,
  type ResearchState,
} from "@core/research/deepResearch";
import type { ResearchCardContext } from "./researchCardContext";
import { renderPlan } from "./researchPlanView";
import { disposePlanObservers } from "./researchPlanObservers";
import { renderPlanEditor } from "./researchPlanEditor";
import { renderPlanModeSelector } from "./researchPlanModeSelector";
import { cancelAction, renderActions } from "./researchCardActions";
import { renderPlanDecisionPanel } from "./researchPlanDecisionPanel";
import { renderProgress } from "./researchProgressCard";
import { renderEarlierTurn, renderEndedResearch } from "./researchReportCard";
import { renderBrief } from "./researchBriefCard";

export type { ResearchCardContext } from "./researchCardContext";

/**
 * Renders a research reference against the current section state. The latest pending plan owns
 * its decision controls. A finished research shows its report in its latest turn and a compact
 * link to it in earlier turns.
 */
export function renderResearchCard(
  containerEl: HTMLElement,
  reference: unknown,
  context: ResearchCardContext,
): void {
  if (!isReference(reference)) return;
  const { view, t } = context;
  const cardEl = containerEl.createDiv({ cls: "attest-research-card" });
  if (view.status === "unreadable") {
    cardEl.createDiv({
      cls: "attest-research-card__notice attest-research-card__notice--error",
      text: t("chat.deepResearch.unreadable", { reason: view.reason }),
    });
    return;
  }
  const active = view.active?.researchId === reference.researchId ? view.active : null;
  if (!active) {
    const latest = context.latestRevisions?.get(reference.researchId);
    if (latest !== undefined && latest > reference.revision) {
      cardEl.addClass("attest-research-card--compact");
      renderEarlierTurn(cardEl, reference.researchId, t);
      return;
    }
    renderEndedResearch(
      cardEl,
      view.history.find((entry) => entry.researchId === reference.researchId),
      t,
      context.exports,
    );
    return;
  }
  if (active.revision !== reference.revision && !isLatestPendingPlan(active, reference, context)) {
    cardEl.createDiv({
      cls: "attest-research-card__notice",
      text: t("chat.deepResearch.superseded"),
    });
    return;
  }
  if (active.brief) renderBrief(cardEl, active, active.brief, context);
  if (active.pending?.kind === "clarification") return;
  if (active.pending?.kind === "plan" && active.plan) {
    renderPendingPlan(cardEl, active, active.plan, context);
    return;
  }
  if (active.plan) renderPlan(cardEl, active.plan, context, active.researchId);
  if (active.plan?.approvedAt) {
    renderPlanModeSelector(cardEl, active, context);
    renderProgress(cardEl, active, active.plan, context);
    return;
  }
  renderActions(cardEl, active, context, [cancelAction(active, t)]);
}

function renderPendingPlan(
  cardEl: HTMLElement,
  state: ResearchState,
  plan: ResearchPlan,
  context: ResearchCardContext,
): void {
  cardEl.addClass("attest-research-card--pending");
  const bodyEl = cardEl.createDiv({ cls: "attest-research-card__plan" });
  const show = (editing: boolean): void => {
    disposePlanObservers(bodyEl);
    bodyEl.empty();
    if (editing) {
      renderPlanModeSelector(bodyEl, state, context);
      renderPlanEditor(bodyEl, state, plan, context, () => show(false));
      return;
    }
    renderPlan(bodyEl, plan, context, state.researchId, cardEl);
    renderPlanDecisionPanel(bodyEl, state, plan.revision, context, () => show(true));
  };
  show(false);
}

/** Keeps the last plan card actionable when a failed turn advances the state without a new card. */
function isLatestPendingPlan(
  state: ResearchState,
  reference: ResearchArtifactReference,
  context: ResearchCardContext,
): boolean {
  return (
    state.phase === "awaiting-approval" &&
    state.pending?.kind === "plan" &&
    state.pending.artifactRevision === state.plan?.revision &&
    reference.revision < state.revision &&
    reference.revision === context.latestRevisions?.get(state.researchId)
  );
}

function isReference(value: unknown): value is ResearchArtifactReference {
  if (typeof value !== "object" || value === null) return false;
  const reference = value as Record<string, unknown>;
  return (
    isResearchId(reference.researchId) &&
    reference.artifact === "plan" &&
    isRevision(reference.revision)
  );
}
