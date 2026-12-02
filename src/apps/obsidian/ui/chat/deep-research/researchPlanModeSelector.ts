import type { MessageKey } from "@adapters/i18n";
import { RESEARCH_PLAN_MODES, type ResearchState } from "@core/research/deepResearch";
import { createMenuDropdown } from "../chatDropdown";
import type { ResearchCardContext } from "./researchCardContext";

/**
 * Renders the plan mode selector of a research card with the mode its chat stores for the research.
 * It is disabled with a hint once no review of the plan can happen any more.
 */
export function renderPlanModeSelector(
  parentEl: HTMLElement,
  state: ResearchState,
  context: ResearchCardContext,
): void {
  const { t } = context;
  const label = t("chat.deepResearch.mode.label");
  const rowEl = parentEl.createDiv({ cls: "attest-research-mode" });
  rowEl.createSpan({ cls: "attest-research-mode__label", text: label });
  const dropdown = createMenuDropdown(rowEl, {
    cls: "attest-research-mode__dropdown",
    menuCls: "attest-chat__research-menu",
    ariaLabel: label,
    placeholder: label,
    items: RESEARCH_PLAN_MODES.map((mode) => ({
      id: mode,
      name: t(`chat.deepResearch.mode.value.${mode}`),
    })),
    initialId: context.planMode(state.researchId),
    onSelect: (id) => {
      const mode = RESEARCH_PLAN_MODES.find((entry) => entry === id);
      if (mode) context.onPlanMode(state.researchId, mode);
    },
  });
  const hint = disabledHint(state);
  if (!hint) return;
  dropdown.setDisabled(true);
  rowEl.createSpan({ cls: "attest-research-mode__hint", text: t(hint) });
}

/** Returns why the mode of a research can no longer matter, or null while it still can. */
function disabledHint(state: ResearchState): MessageKey | null {
  if (state.phase === "awaiting-approval") return null;
  if (!state.review) return "chat.deepResearch.mode.hint.newResearches";
  if (state.phase === "gathering" && !state.discovery) return null;
  return "chat.deepResearch.mode.hint.noReviewPoints";
}
