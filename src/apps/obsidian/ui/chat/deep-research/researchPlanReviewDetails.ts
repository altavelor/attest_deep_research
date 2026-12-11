import type { Translate } from "@adapters/i18n";

/** Lists the remarks of a review round and the titles of the items it added, both as literal text. */
export function renderReviewRoundLists(
  panel: HTMLElement,
  remarks: readonly string[],
  fixTitles: readonly string[],
  t: Translate,
): void {
  const list = (heading: string, items: readonly string[]): void => {
    if (items.length === 0) return;
    const section = panel.createDiv();
    section.createDiv({ text: heading });
    const rows = section.createEl("ul");
    for (const text of items) rows.createEl("li", { text, attr: { dir: "auto" } });
  };
  list(t("chat.deepResearch.final.reviewRemarks"), remarks);
  list(t("chat.deepResearch.final.reviewFixes"), fixTitles);
}
