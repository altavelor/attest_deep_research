import { MarkdownRenderer, setIcon } from "obsidian";

import type { ParentTimelineEvent } from "@core/chat/subAgentPlacement";
import { ChatDisplayMessage } from "@core/conversation";
import { messageMarkdownContent } from "@core/conversation";
import { linkifyUrlCitations, shortUrlCitationLabel } from "@application/use-cases/research";
import type { Translate } from "@adapters/i18n";
import { buildCitationRefs } from "./citations/CitationPopover";
import { citationEvidence } from "./citations/citationEvidence";
import { renderInlineCitationAnchors } from "./citationAnchorRenderer";
import type { ChatTranscriptOptions } from "./ChatTranscript";
import { RenderVersionTracker } from "./renderVersion";
import { transcriptEventPlacement } from "./subAgentEventPlacement";
import {
  captureWorkflowUiState,
  disposeWorkflowNodes,
  renderWorkflowNodes,
  WorkflowRenderContext,
} from "./workflowRenderer";
import { disposeAnswerArtifacts, renderAnswerArtifacts } from "./artifacts";
import { renderResearchCard } from "./deep-research/researchPlanCard";
import { disposePlanObservers } from "./deep-research/researchPlanObservers";
import { disposePlanEditors } from "./deep-research/researchPlanEditor";
import { renderClarificationCard } from "./clarificationCard";

const renderVersionsByAnswer = new WeakMap<HTMLElement, RenderVersionTracker>();

export function renderAssistantMessageContent(
  contentEl: HTMLElement,
  message: ChatDisplayMessage,
  options: ChatTranscriptOptions,
): void {
  const progressEl = contentEl.createDiv({ cls: "attest-chat__research-progress-host" });
  const hasWorkflow = renderWorkflowNodes(
    progressEl,
    message,
    createWorkflowRenderContext(options),
    undefined,
    messageEvents(message, options),
  );
  contentEl.toggleClass("attest-chat__message-content--workflow", hasWorkflow);
  if (message.isFallback) {
    renderFallbackBanner(contentEl, options.t, message.fallbackReason);
  }
  const answerEl = contentEl.createDiv({ cls: "attest-chat__answer-content markdown-rendered" });
  renderAssistantAnswer(answerEl, message, options, hasWorkflow);
}

export function patchAssistantMessageContent(
  messageEl: HTMLElement,
  message: ChatDisplayMessage,
  options: ChatTranscriptOptions,
): boolean {
  const progressEl = messageEl.querySelector<HTMLElement>(".attest-chat__research-progress-host");
  const answerEl = messageEl.querySelector<HTMLElement>(".attest-chat__answer-content");
  if (!progressEl || !answerEl) return false;

  const contentEl = progressEl.parentElement;
  const uiState = captureWorkflowUiState(progressEl);
  disposeWorkflowNodes(progressEl);
  progressEl.empty();
  const hasWorkflow = renderWorkflowNodes(
    progressEl,
    message,
    createWorkflowRenderContext(options),
    uiState,
    messageEvents(message, options),
  );
  contentEl?.toggleClass("attest-chat__message-content--workflow", hasWorkflow);
  messageEl.querySelector<HTMLElement>(".attest-chat__fallback-notice")?.remove();
  if (message.isFallback && answerEl.parentElement) {
    renderFallbackBanner(answerEl.parentElement, options.t, message.fallbackReason);
  }
  disposeAnswerArtifacts(answerEl);
  disposePlanObservers(answerEl);
  disposePlanEditors(answerEl);
  answerEl.empty();
  renderAssistantAnswer(answerEl, message, options, hasWorkflow);
  return true;
}

function createWorkflowRenderContext(options: ChatTranscriptOptions): WorkflowRenderContext {
  return {
    app: options.app,
    markdownContext: options.markdownContext,
    isDebugMode: options.isDebugMode,
    t: options.t,
    onOpenToolOutput: options.onOpenToolOutput,
    ...(options.onOpenSubAgentSession
      ? { onOpenSubAgentSession: options.onOpenSubAgentSession }
      : {}),
  };
}

function messageEvents(
  message: ChatDisplayMessage,
  options: ChatTranscriptOptions,
): readonly ParentTimelineEvent[] {
  if (message.id === undefined) return [];
  return transcriptEventPlacement(options).byMessageId.get(message.id) ?? [];
}

function renderAssistantAnswer(
  answerEl: HTMLElement,
  message: ChatDisplayMessage,
  options: ChatTranscriptOptions,
  hasWorkflow: boolean,
): void {
  const citationRefs = buildCitationRefs(citationEvidence(message));
  const versionTracker = renderVersionsByAnswer.get(answerEl) ?? new RenderVersionTracker();
  renderVersionsByAnswer.set(answerEl, versionTracker);
  const renderVersion = versionTracker.next();
  renderAssistantAnswerHeader(answerEl, message, hasWorkflow);
  if (message.research && options.research) {
    renderResearchCard(answerEl, message.research, options.research);
  }
  if (message.answer?.clarification && options.clarification) {
    renderClarificationCard(answerEl, message, options.messages, options.clarification);
  }
  void MarkdownRenderer.render(
    options.app,
    answerMarkdown(message),
    answerEl,
    "",
    options.markdownContext,
  ).then(() => {
    if (!versionTracker.isCurrent(renderVersion)) return;
    renderInlineCitationAnchors(answerEl, citationRefs, options);
    renderAnswerArtifacts(answerEl, message.answer?.artifacts, {
      app: options.app,
      t: options.t,
      getDirection: options.getDirection,
      ...(options.documentImages ? { documentImages: options.documentImages } : {}),
    });
  });
}

/**
 * The model cites web sources with the `[url:https://…]` handle. While a run
 * streams the handle has not been resolved yet, so it becomes a short clickable
 * link to stay readable. A completed answer carries normalized handles that the
 * citation anchors render instead, and is left untouched.
 */
function answerMarkdown(message: ChatDisplayMessage): string {
  const content = messageMarkdownContent(message);
  if (!message.answer) {
    return linkifyUrlCitations(content, { label: shortUrlCitationLabel });
  }
  return content;
}

/**
 * The status dot terminates the workflow timeline, so it is rendered only for a
 * message that has one; an Instant run shows no timeline and no dot. The message
 * actions live in the message header instead.
 */
function renderAssistantAnswerHeader(
  answerEl: HTMLElement,
  message: ChatDisplayMessage,
  hasWorkflow: boolean,
): void {
  const hasFinalAnswerText = messageMarkdownContent(message).trim().length > 0;
  if (!hasWorkflow || !hasFinalAnswerText) return;

  const header = answerEl.createDiv({ cls: "attest-chat__answer-header" });
  header.createSpan({
    cls: "attest-chat__answer-status-dot",
    attr: { "aria-hidden": "true" },
  });
}

function renderFallbackBanner(containerEl: HTMLElement, t: Translate, reason?: string): void {
  const reasonLabel: Record<string, string> = {
    "loop-detected": t("chat.fallback.loopDetected"),
    "model-round-limit-exceeded": t("chat.fallback.modelRoundLimitExceeded"),
    "tool-call-limit-exceeded": t("chat.fallback.toolCallLimitExceeded"),
    "tool-result-budget-exceeded": t("chat.fallback.toolResultBudgetExceeded"),
    "context-limit-exceeded": t("chat.fallback.contextLimitExceeded"),
  };
  const bannerEl = containerEl.createDiv({ cls: "attest-chat__fallback-notice" });
  const iconEl = bannerEl.createSpan({ cls: "attest-chat__fallback-notice-icon" });
  setIcon(iconEl, "alert-triangle");
  const text = reason
    ? (reasonLabel[reason] ?? t("chat.fallback.other", { reason }))
    : t("chat.fallback.incomplete");
  bannerEl.createSpan({
    cls: "attest-chat__fallback-notice-text",
    text: t("chat.fallback.partial", { reason: text }),
  });
}
