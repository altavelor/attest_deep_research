import type { Translate } from "@adapters/i18n";

/** Warns below a branch that results from notes will reach a branch that searches the web. */
export function renderHandoffWarning(itemEl: HTMLElement, t: Translate): HTMLElement {
  return itemEl.createDiv({
    cls: "attest-research-card__handoff-warning",
    text: t("chat.deepResearch.card.notesToWeb"),
  });
}
