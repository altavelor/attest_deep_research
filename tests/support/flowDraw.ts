import type { Translate } from "@adapters/i18n";
import { RunFlow } from "@apps/obsidian/ui/diagnostics/report/types";
import { emitDom } from "@apps/obsidian/ui/diagnostics/view/emitDom";
import { flowNodes } from "@apps/obsidian/ui/diagnostics/view/chat/turn";

/** Draws one run flow into the container the way the chat window draws it under an opened turn. */
export function drawFlow(container: HTMLElement, flow: RunFlow, t?: Translate): void {
  emitDom(container, flowNodes(flow, t));
}

/** Finds the card of a drawn flow by its title, since the drawn flow carries no anchors. */
export function flowCard(container: HTMLElement, title: string): HTMLElement | null {
  const titles = Array.from(container.querySelectorAll("summary.dr-card-title"));
  return titles.find((summary) => summary.textContent === title)?.closest("details") ?? null;
}
