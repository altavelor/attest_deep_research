import { phaseDelay, RING_PERIOD_MS } from "./motion";
import { createWorkflowIcon, type WorkflowIconKey } from "./workflowIcons";

export type MarkerTone = "thinking" | "tool" | "failed" | "done" | "agent" | "stopped";

export function workflowMarker(
  parent: HTMLElement,
  key: WorkflowIconKey,
  tone: MarkerTone,
  options?: { inline?: boolean },
): HTMLElement {
  const marker = parent.createSpan({
    cls: `attest-chat__workflow-marker attest-chat__workflow-marker--${tone}`,
    attr: { "aria-hidden": "true" },
  });
  if (options?.inline) marker.classList.add("attest-chat__workflow-marker--inline");
  const icon = createWorkflowIcon(marker, key);
  if (key === "ring") {
    icon.classList.add("attest-chat__workflow-icon--ring");
    icon.style.animationDelay = phaseDelay(RING_PERIOD_MS);
  }
  return marker;
}
