import { setIcon } from "obsidian";

import type { Translate } from "@adapters/i18n";
import { DEFAULT_LOCALE } from "@core/i18n";
import { estimateTextTokens } from "@core/research";
import { createWaveLabel } from "./motion";
import { enterNode } from "./nodeMotion";
import type { WorkflowUiState } from "./renderContext";
import type { TimelineScope } from "./timelineResources";
import { workflowMarker } from "./workflowMarker";

/**
 * Renders one reasoning step as a closed details block whose summary shows the label, a token
 * estimate of the text and the caret; the text body is always in the DOM and the open state
 * survives rebuilds through the caller's state or the view's store.
 */
export function renderThinkingNode(
  listEl: HTMLElement,
  id: string,
  content: string,
  context: { active: boolean; scope: TimelineScope; uiState?: WorkflowUiState },
): void {
  const { active, scope, uiState } = context;
  const renderContext = scope.context;
  const node = listEl.createDiv({
    cls: "attest-chat__workflow-node attest-chat__workflow-node--thinking",
  });
  const entrance = enterNode(node, scope.motion.entrance(`thinking:${id}`));
  workflowMarker(node, active ? "ring" : "reasoning", "thinking");
  const details = node.createDiv({ cls: "attest-chat__workflow-body" }).createEl("details", {
    cls: "attest-chat__thinking",
    attr: { "data-thinking-id": id },
  });
  bindThinkingOpen(details, id, scope, uiState);
  const summary = details.createEl("summary", { cls: "attest-chat__thinking-summary" });
  const label = renderContext.t("chat.workflow.thinking");
  if (active) createWaveLabel(summary, label, undefined, renderContext.locale, entrance);
  else summary.createSpan({ text: label });
  if (content.trim()) {
    const count = new Intl.NumberFormat(renderContext.locale ?? DEFAULT_LOCALE).format(
      estimateTextTokens(content),
    );
    summary.createSpan({
      cls: "attest-chat__thinking-tokens",
      text: renderContext.t("chat.workflow.thinkingTokens", { count }),
    });
  }
  setIcon(summary.createSpan({ cls: "attest-chat__thinking-caret" }), "chevron-right");
  scope.resources.renderMarkdown(content, details.createDiv({ cls: "attest-chat__workflow-text" }));
}

/**
 * Opens a Thinking block that the caller or the view's store remembers as open and writes the
 * user's later toggles back to the store under the run's scope, since segment ids repeat across
 * runs; the listener ends with the timeline render.
 */
export function bindThinkingOpen(
  details: HTMLDetailsElement,
  id: string,
  scope: TimelineScope,
  uiState?: WorkflowUiState,
): void {
  const store = scope.context.uiStore;
  const storeKey = `${scope.scopeId}\u0000${id}`;
  details.open = Boolean(uiState?.openThinking.has(id) || store?.isThinkingOpen(storeKey));
  if (!store) return;
  details.addEventListener("toggle", () => store.setThinkingOpen(storeKey, details.open), {
    signal: scope.resources.listenerSignal,
  });
}

export function renderSummaryNode(
  listEl: HTMLElement,
  content: string,
  scope: TimelineScope,
  key: string,
): void {
  const node = listEl.createDiv({
    cls: "attest-chat__workflow-node attest-chat__workflow-node--summary",
  });
  enterNode(node, scope.motion.entrance(`checkpoint:${key}`));
  workflowMarker(node, "checkpoint", "thinking");
  scope.resources.renderMarkdown(
    content,
    node
      .createDiv({ cls: "attest-chat__workflow-body" })
      .createDiv({ cls: "attest-chat__workflow-text" }),
  );
}

export function renderWorkflowIndicator(
  listEl: HTMLElement,
  isStreaming: boolean,
  isFinalizing: boolean,
  hasStreamingCheckpoint: boolean,
  t: Translate,
  locale: string | undefined,
  activeReasoningId?: string,
): void {
  if (isFinalizing) renderActiveThinkingNode(listEl, "finalizing", t, locale);
  else if (isStreaming && !hasStreamingCheckpoint && !activeReasoningId) {
    renderActiveThinkingNode(listEl, "thinking", t, locale);
  }
}

function renderActiveThinkingNode(
  listEl: HTMLElement,
  phase: "thinking" | "finalizing",
  t: Translate,
  locale: string | undefined,
): void {
  const isFinalizing = phase === "finalizing";
  const node = listEl.createDiv({
    cls: `attest-chat__workflow-node attest-chat__workflow-node--thinking-active${isFinalizing ? " attest-chat__workflow-node--finalizing" : ""}`,
  });
  if (isFinalizing) workflowMarker(node, "finalizing", "done");
  else workflowMarker(node, "ring", "thinking");
  createWaveLabel(
    node.createDiv({ cls: "attest-chat__workflow-heading" }),
    isFinalizing ? t("chat.workflow.finalizing") : t("chat.workflow.thinkingActive"),
    undefined,
    locale,
  );
}
