import { MarkdownRenderer, setIcon } from "obsidian";

import type { ParentTimelineEvent } from "@core/chat/subAgentPlacement";
import { ChatDisplayMessage } from "@core/conversation";
import { TAIL_CHARS } from "@core/chat/answerReveal";
import { DEFAULT_LOCALE } from "@core/i18n";
import { messageMarkdownContent } from "@core/conversation";
import { hideBlockFences } from "@core/research/deepResearch";
import { sanitizeAnswerArtifacts, splitArtifactMarkers, type AnswerArtifact } from "@core/media";
import { linkifyUrlCitations, shortUrlCitationLabel } from "@application/use-cases/research";
import type { Translate } from "@adapters/i18n";
import { buildCitationRefs, type ChatCitationRef } from "./citations/CitationPopover";
import { citationEvidence } from "./citations/citationEvidence";
import {
  bindCitationChips,
  openCitationRef,
  renderInlineCitationAnchors,
  renderInlineCitationReplacements,
} from "./citationAnchorRenderer";
import type { ChatTranscriptOptions } from "./ChatTranscript";
import { RenderVersionTracker } from "./renderVersion";
import { renderStreamedAnswer } from "./streamedAnswer";
import { applyTailFade } from "./tailFade";
import { transcriptEventPlacement } from "./subAgentEventPlacement";
import { createNodeMotion, openLiveLog, workflowMarker, workflowScopeId } from "./workflow/index";
import { ARTIFACT_ENTER_MS } from "./artifacts/artifactMotion";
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

const STREAM_CLASS = "attest-chat__answer-stream";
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
  renderAssistantAnswer(answerEl, message, options, hasWorkflow, options.answerReveal?.(message));
}

export interface AssistantPatchOptions {
  workflow?: boolean;
}

/**
 * Updates the content of an assistant message in place. With `workflow: false` the timeline and
 * the fallback banner are left as they are, so a frame that only advances the answer reveal does
 * not rebuild them or render their Markdown again.
 */
export function patchAssistantMessageContent(
  messageEl: HTMLElement,
  message: ChatDisplayMessage,
  options: ChatTranscriptOptions,
  patch: AssistantPatchOptions = {},
): boolean {
  const progressEl = messageEl.querySelector<HTMLElement>(".attest-chat__research-progress-host");
  const answerEl = messageEl.querySelector<HTMLElement>(".attest-chat__answer-content");
  if (!progressEl || !answerEl) return false;

  const contentEl = progressEl.parentElement;
  let hasWorkflow: boolean;
  if (patch.workflow === false) {
    hasWorkflow = contentEl?.classList.contains("attest-chat__message-content--workflow") ?? false;
  } else {
    const uiState = captureWorkflowUiState(progressEl);
    disposeWorkflowNodes(progressEl);
    progressEl.empty();
    hasWorkflow = renderWorkflowNodes(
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
  }
  const reveal = options.answerReveal?.(message);
  disposeAnswerArtifacts(answerEl);
  disposePlanObservers(answerEl);
  disposePlanEditors(answerEl);
  if (reveal) removeAllButStream(answerEl);
  else answerEl.empty();
  renderAssistantAnswer(answerEl, message, options, hasWorkflow, reveal);
  return true;
}

function removeAllButStream(answerEl: HTMLElement): void {
  for (const child of Array.from(answerEl.children)) {
    if (!child.classList.contains(STREAM_CLASS)) child.remove();
  }
}

function createWorkflowRenderContext(options: ChatTranscriptOptions): WorkflowRenderContext {
  return {
    app: options.app,
    markdownContext: options.markdownContext,
    isDebugMode: options.isDebugMode,
    t: options.t,
    locale: options.locale,
    onOpenToolOutput: options.onOpenToolOutput,
    ...(options.onOpenSubAgentSession
      ? { onOpenSubAgentSession: options.onOpenSubAgentSession }
      : {}),
    ...(options.workflowUiStore ? { uiStore: options.workflowUiStore } : {}),
    ...(options.foldFinishedRuns ? { foldFinished: true } : {}),
    ...(options.requestRender ? { requestRender: options.requestRender } : {}),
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
  reveal: { text: string; fadeOffset: number } | undefined,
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
  if (reveal) {
    renderStreamingAnswer(answerEl, message, options, reveal, {
      refs: citationRefs,
      isCurrent: () => versionTracker.isCurrent(renderVersion),
    });
    return;
  }
  const placement = placeAnswerArtifacts(answerMarkdown(message), message.answer?.artifacts);
  const slots: HTMLElement[] = [];
  let rendered: Promise<unknown>;
  if (placement.placed.length === 0) {
    rendered = renderMarkdown(placement.segments[0], answerEl, options);
  } else {
    const blocks = placement.segments.map((_, index) => {
      const block = answerEl.createDiv({ cls: "markdown-rendered" });
      if (index < placement.placed.length) {
        slots.push(answerEl.createDiv({ cls: "attest-chat__answer-artifact-slot" }));
      }
      return block;
    });
    rendered = Promise.all(
      placement.segments.map((segment, index) => renderMarkdown(segment, blocks[index], options)),
    );
  }
  const motion = createNodeMotion(options.workflowUiStore, workflowScopeId(message), "complete");
  void rendered.then(() => {
    if (!versionTracker.isCurrent(renderVersion)) return;
    renderInlineCitationAnchors(answerEl, citationRefs, options);
    const artifactOptions = {
      app: options.app,
      t: options.t,
      locale: options.locale ?? DEFAULT_LOCALE,
      answerDate: message.answer?.createdAt ?? message.createdAt,
      citation: (id: string) => citationRefs.find((ref) => ref.chunkIds.has(id)),
      openCitation: (ref: ChatCitationRef) => openCitationRef(ref, options),
      getDirection: options.getDirection,
      entrance: (id: string) => motion.entrance(`artifact:${id}`, ARTIFACT_ENTER_MS),
      ...(options.documentImages ? { documentImages: options.documentImages } : {}),
    };
    placement.placed.forEach((artifact, index) => {
      renderAnswerArtifacts(slots[index], [artifact], artifactOptions);
    });
    renderAnswerArtifacts(answerEl, placement.remaining, artifactOptions);
    bindCitationChips(answerEl, citationRefs, options);
  });
}

function renderStreamingAnswer(
  answerEl: HTMLElement,
  message: ChatDisplayMessage,
  options: ChatTranscriptOptions,
  reveal: { text: string; fadeOffset: number },
  context: { refs: ChatCitationRef[]; isCurrent: () => boolean },
): void {
  const existing = Array.from(answerEl.children).find((child) =>
    child.classList.contains(STREAM_CLASS),
  );
  openLiveLog(options.workflowUiStore, workflowScopeId(message));
  const streamEl =
    (existing as HTMLElement | undefined) ?? answerEl.createDiv({ cls: STREAM_CLASS });
  answerEl.appendChild(streamEl);
  const visible = answerMarkdown({ ...message, content: reveal.text });
  void renderStreamedAnswer(streamEl, {
    markdown: splitArtifactMarkers(visible).segments.join("\n\n"),
    render: (markdown, target) => renderMarkdown(markdown, target, options),
    decorate: (root) => renderInlineCitationReplacements(root, context.refs, options),
    afterTail: (tail) => applyTailFade(tail, { tail: TAIL_CHARS, offset: reveal.fadeOffset }),
    isCurrent: context.isCurrent,
  });
}

function renderMarkdown(
  markdown: string,
  element: HTMLElement,
  options: ChatTranscriptOptions,
): Promise<void> {
  return MarkdownRenderer.render(options.app, markdown, element, "", options.markdownContext);
}

/**
 * Pairs each marker line with the valid artifact it names, placing every artifact at most once. A
 * marker without such an artifact is dropped and the text around it joined, so the segments
 * outnumber the placed artifacts by one.
 */
function placeAnswerArtifacts(
  markdown: string,
  artifacts: readonly AnswerArtifact[] | undefined,
): {
  segments: string[];
  placed: AnswerArtifact[];
  remaining: readonly AnswerArtifact[] | undefined;
} {
  const split = splitArtifactMarkers(markdown);
  const available = sanitizeAnswerArtifacts(artifacts) ?? [];
  const placed: AnswerArtifact[] = [];
  const segments = [split.segments[0]];
  split.ids.forEach((id, index) => {
    const artifact = placed.some((entry) => entry.id === id)
      ? undefined
      : available.find((candidate) => candidate.id === id);
    const next = split.segments[index + 1];
    if (artifact) {
      placed.push(artifact);
      segments.push(next);
    } else {
      segments[segments.length - 1] += next;
    }
  });
  const remaining =
    placed.length === 0 ? artifacts : available.filter((artifact) => !placed.includes(artifact));
  return { segments, placed, remaining };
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
    return linkifyUrlCitations(hideBlockFences(content), { label: shortUrlCitationLabel });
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
  workflowMarker(header, "answer", "done", { inline: true });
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
    text:
      reason === "answer-truncated"
        ? t("chat.fallback.answerTruncated")
        : t("chat.fallback.partial", { reason: text }),
  });
}
