import type { Translate } from "@adapters/i18n";
import type { ToolCard } from "@core/agent";
import { CARD_PERIOD_MS, phaseDelay } from "./motion";

export function renderToolCards(
  parent: HTMLElement,
  cards: readonly ToolCard[],
  t: Translate,
): HTMLElement | undefined {
  if (cards.length === 0) return undefined;
  const label = cards.some((card) => card.state === "loading")
    ? t("chat.workflow.tool.cards.working", { labels: cards.map((card) => card.label).join(", ") })
    : t("chat.workflow.tool.cards.summary", {
        ok: cards.filter((card) => card.state === "ok").length,
        failed: cards.filter((card) => card.state === "failed").length,
      });

  const row = parent.createDiv({
    cls: "attest-chat__tool-cards",
    attr: { role: "group", "aria-label": label },
  });
  cards.forEach((card, index) => {
    const el = row.createSpan({
      cls: `attest-chat__tool-card attest-chat__tool-card--${card.state}`,
    });
    el.createSpan({ text: card.label, attr: { dir: "auto" } });
    if (card.state === "loading")
      el.style.animationDelay = phaseDelay(CARD_PERIOD_MS, undefined, index * 150);
  });
  return row;
}
