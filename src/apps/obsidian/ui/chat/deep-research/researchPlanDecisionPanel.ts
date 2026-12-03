import type { MessageKey } from "@adapters/i18n";
import type { ResearchState, ResearchTurnInput } from "@core/research/deepResearch";
import { cancelAction, sendCardAction, turnKey, type CardAction } from "./researchCardActions";
import type { ResearchCardContext, SentPlanDecision } from "./researchCardContext";
import { renderPlanModeSelector } from "./researchPlanModeSelector";

/** Renders the pending plan's controls, cancellation prompt, and sent status. */
export function renderPlanDecisionPanel(
  parentEl: HTMLElement,
  state: ResearchState,
  planRevision: number,
  context: ResearchCardContext,
  onEdit: () => void,
): void {
  const { t } = context;
  const pending = state.pending;
  if (pending?.kind !== "plan") return;

  const panel = parentEl.createDiv({ cls: "attest-research-decision" });
  const row = panel.createDiv({ cls: "attest-research-decision__row" });
  renderPlanModeSelector(panel, state, context, true);

  const key = turnKey(state);
  const cancel = cancelAction(state, t);
  const decide = (payload: unknown): ResearchTurnInput => ({
    type: "decision",
    decision: {
      researchId: state.researchId,
      decisionId: pending.decisionId,
      expectedRevision: state.revision,
      payload,
    },
  });
  const disabled = (): boolean => context.running === true || context.sentTurns.has(key);
  const showSent = (decision: SentPlanDecision): void => {
    row.empty();
    row.createDiv({
      cls: "attest-research-decision__status",
      text: t(`chat.deepResearch.sent.${decision}`),
      attr: { role: "status" },
    });
  };
  const send = (decision: SentPlanDecision, action: CardAction): void => {
    if (disabled()) return;
    sendCardAction(state, context, action, () => {
      context.sentDecisions?.set(key, decision);
      showSent(decision);
    });
  };

  const add = (label: MessageKey, slot: string, onClick: () => void): HTMLButtonElement => {
    const button = row.createEl("button", {
      cls: `attest-research-card__action ${slot}`,
      text: t(label),
      attr: { type: "button" },
    });
    button.disabled = disabled();
    button.addEventListener("click", onClick);
    return button;
  };

  const showCancel = (): void => {
    row.empty();
    row.createDiv({
      cls: "attest-research-decision__question",
      text: t("chat.deepResearch.cancel.question"),
    });
    add("chat.deepResearch.cancel.back", "", () => showReady().focus()).focus();
    add("chat.deepResearch.cancel.confirm", "mod-warning", () => send("cancel", cancel));
  };

  const showReady = (): HTMLButtonElement => {
    row.empty();
    add("chat.deepResearch.action.approve", "attest-research-decision__approve mod-cta", () =>
      send("approve", {
        label: t("chat.deepResearch.action.approve"),
        turnLabel: t("chat.deepResearch.turn.approve"),
        input: decide({ action: "approve" }),
      }),
    );
    if (context.onEditPlan) {
      add("chat.deepResearch.action.edit", "attest-research-decision__edit", () => {
        if (!disabled()) onEdit();
      });
    }
    if (context.onRegeneratePlan) {
      add("chat.deepResearch.action.regenerate", "attest-research-decision__regenerate", () => {
        if (disabled()) return;
        context.onRegeneratePlan?.({
          researchId: state.researchId,
          planRevision,
          send: (instruction) =>
            send("regenerate", {
              label: t("chat.deepResearch.action.regenerate"),
              turnLabel: instruction
                ? t("chat.deepResearch.turn.regenerateWith", { instruction })
                : t("chat.deepResearch.turn.regenerate"),
              input: decide({ action: "regenerate", instruction }),
            }),
        });
      });
    }
    return add("chat.deepResearch.action.cancel", "attest-research-decision__cancel", showCancel);
  };

  const sent = context.sentDecisions?.get(key);
  if (sent) showSent(sent);
  else showReady();
}
