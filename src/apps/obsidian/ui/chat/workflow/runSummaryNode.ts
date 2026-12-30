import { setIcon } from "obsidian";

import { DEFAULT_LOCALE } from "@core/i18n";
import { enterNode } from "./nodeMotion";
import { formatStepDuration } from "./stepDuration";
import type { TimelineScope } from "./timelineResources";
import type { WorkflowTimelineModel } from "./timelineModel";
import { workflowMarker } from "./workflowMarker";

/**
 * Renders the one-line summary of a finished run, "Worked for 21 s · Steps: 4 ›", as a node
 * whose button folds or expands the run's timeline through the view's store and a re-render.
 */
export function renderRunSummary(
  listEl: HTMLElement,
  model: WorkflowTimelineModel,
  counts: { steps: number; failed: number },
  scope: TimelineScope,
  expanded: boolean,
): void {
  const { context } = scope;
  const { t } = context;
  const node = listEl.createDiv({ cls: "attest-chat__workflow-node" });
  enterNode(node, scope.motion.entrance("run-summary"));
  workflowMarker(node, "checkpoint", "thinking");
  const button = node.createEl("button", {
    cls: "attest-chat__workflow-summary",
    attr: { type: "button", "aria-expanded": String(expanded) },
  });
  const stopped = model.phase === "interrupted";
  const duration =
    model.durationMs === undefined
      ? undefined
      : formatStepDuration(model.durationMs, context.locale ?? DEFAULT_LOCALE);
  const lead =
    duration === undefined
      ? t(stopped ? "chat.workflow.summary.stoppedNoTime" : "chat.workflow.summary.workedNoTime")
      : t(stopped ? "chat.workflow.summary.stopped" : "chat.workflow.summary.worked", { duration });
  button.createSpan({
    text: `${lead} · ${t("chat.workflow.summary.steps", { count: String(counts.steps) })}`,
  });
  if (counts.failed > 0) {
    button.createSpan({ text: " · " });
    button.createSpan({
      cls: "attest-chat__workflow-summary-failed",
      text: t("chat.workflow.summary.failed", { count: String(counts.failed) }),
    });
  }
  setIcon(button.createSpan({ cls: "attest-chat__workflow-summary-caret" }), "chevron-right");
  const restoresFocus = context.uiStore?.toggledScope() === model.scopeId;
  button.addEventListener(
    "click",
    () => {
      context.uiStore?.setExpanded(model.scopeId, !expanded);
      context.uiStore?.markToggled(model.scopeId);
      context.requestRender?.();
      context.uiStore?.clearToggled();
    },
    { signal: scope.resources.listenerSignal },
  );
  if (restoresFocus) button.focus({ preventScroll: true });
}
