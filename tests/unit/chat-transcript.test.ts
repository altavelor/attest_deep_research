// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component } from "obsidian";

import {
  patchActiveAssistantMessage,
  renderChatTranscript,
  renderFollowUps,
  type ChatTranscriptOptions,
} from "@apps/obsidian/ui/chat/ChatTranscript";
import { createTranslator } from "@adapters/i18n";
import { isIntermediateResearchMessage } from "@apps/obsidian/ui/chat/deep-research/researchMessageActions";
import { installObsidianDomHelpers, resetDom } from "../support/domHarness";
import { takeNotices } from "../support/obsidian";
import { pendingResearch } from "../support/deepResearch";
import { planReviewControls } from "../support/researchCards";

function options(overrides: Partial<ChatTranscriptOptions> = {}): ChatTranscriptOptions {
  return {
    app: {} as never,
    markdownContext: new Component(),
    messages: [],
    editingMessageIndex: null,
    assistantLabel: "Attest",
    isDebugMode: false,
    t: ((key: string) => key) as never,
    renderEmptyState: vi.fn(),
    onEditQuestion: vi.fn(),
    onSubmitEditedQuestion: vi.fn(),
    onOpenCitationPopover: vi.fn(),
    onScheduleCitationPopoverClose: vi.fn(),
    onScrollCitationBlockIntoView: vi.fn(),
    onOpenChunk: vi.fn(),
    onOpenToolOutput: vi.fn(),
    onHighlightCitation: vi.fn(),
    onSaveAnswerToNewNote: vi.fn(),
    onAppendAnswerToActiveNote: vi.fn(),
    ...overrides,
  };
}

describe("ChatTranscript", () => {
  beforeEach(() => installObsidianDomHelpers());
  afterEach(() => resetDom());

  it("puts Fork after a separator on the last conversation message only", () => {
    const createdAt = "2026-01-01T00:00:00.000Z";
    const transcript = document.createElement("div");
    const forkAction = vi.fn();
    const messages: ChatTranscriptOptions["messages"] = [
      { role: "user", content: "Question", createdAt },
      { role: "assistant", content: "Answer", createdAt },
      { role: "assistant", content: "Stopped", createdAt, kind: "notice" },
    ];
    const forks = () => transcript.querySelectorAll(".attest-chat__message-fork");
    const separators = () => transcript.querySelectorAll(".attest-chat__message-actions-separator");

    renderChatTranscript(transcript, options({ messages, forkAction }));
    expect(forks()).toHaveLength(1);
    expect(forks()[0]?.closest(".attest-chat__message")?.textContent).toContain("Answer");
    expect(forks()[0]?.previousElementSibling).toBe(separators()[0]);
    transcript.querySelector<HTMLButtonElement>(".attest-chat__message-fork")?.click();
    expect(forkAction).toHaveBeenCalledOnce();

    renderChatTranscript(
      transcript,
      options({ messages: [{ role: "assistant", content: "", createdAt }], forkAction }),
    );
    expect(forks()).toHaveLength(1);
    expect(separators()).toHaveLength(0);

    renderChatTranscript(transcript, options({ messages }));
    expect(forks()).toHaveLength(0);

    const onRollback = vi.fn();
    const rollback = () =>
      transcript.querySelector<HTMLButtonElement>(".attest-chat__message-rollback");
    const rollbackAction = { disabledReason: null, onRollback };
    renderChatTranscript(transcript, options({ messages, forkAction, rollbackAction }));
    expect(rollback()?.previousElementSibling).toBe(forks()[0]);
    rollback()?.click();
    expect(onRollback).toHaveBeenCalledOnce();

    takeNotices();
    renderChatTranscript(
      transcript,
      options({ messages, rollbackAction: { disabledReason: "Too early", onRollback } }),
    );
    expect(rollback()?.getAttribute("aria-disabled")).toBe("true");
    expect(rollback()?.getAttribute("title")).toBe("Too early");
    rollback()?.click();
    expect(onRollback).toHaveBeenCalledOnce();
    expect(takeNotices().map((notice) => notice.message)).toEqual(["Too early"]);
  });

  it("keeps the fork origin between the copied history and the new messages", () => {
    const createdAt = "2026-01-01T00:00:00.000Z";
    const transcript = document.createElement("div");
    renderChatTranscript(
      transcript,
      options({
        messages: [
          { role: "user", content: "Copied question", createdAt, timelineSequence: 4 },
          { role: "assistant", content: "Copied answer", createdAt, timelineSequence: 6 },
          { role: "user", content: "New question", createdAt, timelineSequence: 10 },
        ],
        forkOrigin: {
          beforeSequence: 10,
          render: (el) => {
            el.createDiv({ cls: "fork-divider" });
          },
        },
      }),
    );

    const divider = transcript.querySelector(".fork-divider");
    expect(divider?.previousElementSibling?.textContent).toContain("Copied answer");
    expect(divider?.nextElementSibling?.textContent).toContain("New question");
  });

  it("shows the empty state when only internal compaction markers remain", () => {
    const transcript = document.createElement("div");
    const renderEmptyState = vi.fn();

    renderChatTranscript(
      transcript,
      options({
        renderEmptyState,
        messages: [
          {
            role: "assistant",
            content: "internal summary",
            createdAt: "2026-01-01T00:00:00.000Z",
            kind: "compact-summary",
          },
        ],
      }),
    );

    expect(renderEmptyState).toHaveBeenCalledWith(transcript);
    expect(transcript.querySelector(".attest-chat__message")).toBeNull();
  });

  it("names only the output limit on the banner of a cut answer", () => {
    const transcript = document.createElement("div");

    renderChatTranscript(
      transcript,
      options({
        messages: ["answer-truncated", "loop-detected"].map((fallbackReason) => ({
          role: "assistant" as const,
          content: "Answer.",
          createdAt: "2026-01-01T00:00:00.000Z",
          isFallback: true as const,
          fallbackReason,
        })),
      }),
    );

    expect(
      Array.from(
        transcript.querySelectorAll(".attest-chat__fallback-notice-text"),
        (banner) => banner.textContent,
      ),
    ).toEqual(["chat.fallback.answerTruncated", "chat.fallback.partial"]);
  });

  it("renders a clarification reply as one compact line and a typed reply in full", () => {
    const transcript = document.createElement("div");
    const at = "2026-01-01T12:34:00.000Z";
    renderChatTranscript(
      transcript,
      options({
        t: createTranslator("ru").t,
        messages: [
          {
            role: "user",
            content: "Answers:\n\n1. Which database?\nAnswer: Postgres",
            createdAt: at,
            clarificationReply: { answers: { "question-1": "Postgres" }, skipped: false },
          },
          {
            role: "user",
            content: "skip",
            createdAt: at,
            clarificationReply: { answers: {}, skipped: true },
          },
          { role: "user", content: "Postgres, please", createdAt: at },
        ],
      }),
    );
    const texts = [...transcript.querySelectorAll(".attest-chat__message-text")].map(
      (el) => el.textContent,
    );
    expect(texts).toEqual([
      "Ответы на уточняющие вопросы (1)",
      "Продолжено без уточнения",
      "Postgres, please",
    ]);
  });

  it("renders attached context names and submits or cancels an edited user question", () => {
    const transcript = document.createElement("div");
    const onEditQuestion = vi.fn();
    const onSubmitEditedQuestion = vi.fn();
    const base = options({
      messages: [
        {
          role: "user",
          content: "Explain the plan",
          createdAt: "2026-01-01T12:34:00.000Z",
          contextPaths: ["Notes/Plan.md", "Books/"],
        },
      ],
      onEditQuestion,
      onSubmitEditedQuestion,
    });

    renderChatTranscript(transcript, base);
    expect(Array.from(transcript.querySelectorAll(".attest-chat__message-context-name"))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ textContent: "Plan.md" }),
        expect.objectContaining({ textContent: "Books" }),
      ]),
    );
    transcript.querySelector<HTMLButtonElement>(".attest-chat__message-edit")?.click();
    expect(onEditQuestion).toHaveBeenCalledWith(0);

    renderChatTranscript(transcript, { ...base, editingMessageIndex: 0 });
    const editor = transcript.querySelector<HTMLTextAreaElement>("textarea");
    editor!.value = "Updated plan";
    editor!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    editor!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(onSubmitEditedQuestion).toHaveBeenCalledWith(0, "Updated plan");
    expect(onEditQuestion).toHaveBeenLastCalledWith(-1);
  });

  it("renders no follow-ups for an empty list and sends the selected follow-up", () => {
    const container = document.createElement("div");
    const onSelect = vi.fn();

    renderFollowUps(container, [], onSelect, ((key: string) => key) as never);
    expect(container.children).toHaveLength(0);

    renderFollowUps(container, ["What changed?"], onSelect, ((key: string) => key) as never);
    container.querySelector<HTMLButtonElement>(".attest-chat__followup")?.click();

    expect(onSelect).toHaveBeenCalledWith("What changed?");
  });

  it("does not patch a transcript unless its latest visible message and DOM row are both assistant messages", () => {
    const transcript = document.createElement("div");
    expect(
      patchActiveAssistantMessage(
        transcript,
        options({
          messages: [{ role: "user", content: "Question", createdAt: "2026-01-01T00:00:00.000Z" }],
        }),
      ),
    ).toBe(false);

    const assistant = document.createElement("div");
    assistant.className = "attest-chat__message attest-chat__message--assistant";
    transcript.append(assistant);
    expect(
      patchActiveAssistantMessage(
        transcript,
        options({
          messages: [
            { role: "assistant", content: "Answer", createdAt: "2026-01-01T00:00:00.000Z" },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("keeps a textarea editable when Shift+Enter is used instead of submitting the question", () => {
    const transcript = document.createElement("div");
    const onSubmitEditedQuestion = vi.fn();
    renderChatTranscript(
      transcript,
      options({
        editingMessageIndex: 0,
        onSubmitEditedQuestion,
        messages: [{ role: "user", content: "Draft", createdAt: "2026-01-01T00:00:00.000Z" }],
      }),
    );
    transcript
      .querySelector<HTMLTextAreaElement>("textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));

    expect(onSubmitEditedQuestion).not.toHaveBeenCalled();
  });

  it("gives no header actions to the intermediate messages of a Deep Research run", () => {
    const transcript = document.createElement("div");
    const at = "2026-01-01T12:34:00.000Z";
    renderChatTranscript(
      transcript,
      options({
        messages: [
          { role: "user", content: "Question", createdAt: at },
          { role: "user", content: "Approve the plan", createdAt: at, researchTurn: true },
        ],
      }),
    );
    expect(
      [...transcript.querySelectorAll(".attest-chat__message")].map(
        (el) => el.querySelectorAll(".attest-chat__message-actions button").length,
      ),
    ).toEqual([2, 0]);

    const active = pendingResearch();
    const context = {
      view: {
        status: "ready" as const,
        active,
        history: [
          { researchId: "done", report: {} },
          { researchId: "failed", report: null },
        ] as never,
      },
      t: ((key: string) => key) as never,
      sentTurns: new Set<string>(),
      ...planReviewControls(),
      latestRevisions: new Map([["done", 3]]),
      onTurn: vi.fn(),
    };
    const turn = (researchId: string, revision: number) => ({
      role: "assistant" as const,
      content: "Turn",
      createdAt: at,
      research: { researchId, artifact: "plan" as const, revision },
    });
    expect(
      [
        turn(active.researchId, active.revision),
        turn("done", 1),
        turn("done", 3),
        turn("failed", 2),
        { role: "assistant" as const, content: "Answer", createdAt: at },
      ].map((message) => isIntermediateResearchMessage(message, context)),
    ).toEqual([true, true, false, true, false]);
  });

  it("titles an answer header with its token usage and duration and skips other messages and counts that are not token counts", () => {
    const transcript = document.createElement("div");
    const at = "2026-01-01T12:34:00.000Z";
    const answer = (inputTokens: number, durationMs?: number) =>
      ({
        role: "assistant",
        content: "A",
        createdAt: at,
        usage: { inputTokens, outputTokens: 6 },
        researchProgress: {
          phase: "complete",
          reasoning: { phase: "complete", segments: [], durationMs },
          chain: [],
        },
      }) as never;
    const transcriptOptions = options({
      locale: "de",
      t: ((key: string, params?: Record<string, unknown>) =>
        `${key} ${JSON.stringify(params)}`) as never,
      messages: [
        answer(12345, 21000),
        answer(12345, -1),
        answer(-1),
        answer(1.5),
        {
          role: "user",
          content: "C",
          createdAt: at,
          usage: { inputTokens: 1, outputTokens: 2 },
        },
        answer(2 ** 53),
      ],
    });
    renderChatTranscript(transcript, transcriptOptions);
    const headers = [...transcript.querySelectorAll(".attest-chat__message-header")];
    expect(headers.map((el) => el.getAttribute("title"))).toEqual([
      'chat.message.tokens {"input":"12.345","output":"6"} · 21 Sek.',
      'chat.message.tokens {"input":"12.345","output":"6"}',
      null,
      null,
      null,
      null,
    ]);
    expect(transcript.querySelector(".attest-chat__message-usage")).toBeNull();

    headers[5].setAttribute("title", "stale");
    expect(patchActiveAssistantMessage(transcript, transcriptOptions)).toBe(true);
    expect(headers[5].getAttribute("title")).toBeNull();
  });

  it("renders no diagnostic action for a debug assistant response and preserves its model label", () => {
    const transcript = document.createElement("div");
    const diagnostics = { contextMode: "include" } as never;

    renderChatTranscript(
      transcript,
      options({
        assistantLabel: "Fallback model",
        isDebugMode: true,
        messages: [
          {
            role: "assistant",
            content: "A grounded answer",
            createdAt: "2026-01-01T12:34:00.000Z",
            modelName: "Research model",
            contextDiagnostics: diagnostics,
          },
          {
            role: "user",
            content: "A question",
            createdAt: "2026-01-01T12:33:00.000Z",
            contextDiagnostics: diagnostics,
          },
        ],
      }),
    );

    expect(transcript.querySelector(".attest-chat__message-label")?.textContent).toBe(
      "Research model",
    );
    expect(transcript.querySelector(".attest-chat__message-diagnostic")).toBeNull();
  });

  it("adds the sources block and puts the answer actions in the final answer block when a streamed answer completes", () => {
    const transcript = document.createElement("div");
    const streaming = {
      role: "assistant" as const,
      content: "Partial",
      createdAt: "2026-01-01T12:34:00.000Z",
    };
    const chunk = {
      id: "chunk-1",
      text: "Evidence text",
      score: 1,
      contentHash: "chunk-1",
      source: { id: "chunk-1", kind: "note", title: "Plan.md", path: "Notes/Plan.md" },
    } as never;
    const completed = {
      ...streaming,
      content: "Final answer",
      evidence: [chunk],
      usage: { inputTokens: 1, outputTokens: 2 },
      researchProgress: {
        phase: "complete",
        reasoning: {
          phase: "complete",
          durationMs: 0,
          segments: [{ id: "summary-1", kind: "summary", content: "Weighing the plan." }],
        },
        chain: [],
      },
      answer: {
        question: "Question",
        answer: "Final answer",
        citations: [{ id: "chunk-1", label: "Plan.md" }],
        followUpQuestions: [],
        createdAt: "2026-01-01T12:34:00.000Z",
      },
    } as never;

    renderChatTranscript(transcript, options({ messages: [streaming] }));
    expect(transcript.querySelector(".attest-chat__citation-blocks")).toBeNull();
    expect(transcript.querySelector(".attest-chat__message-save-answer")).toBeNull();

    expect(patchActiveAssistantMessage(transcript, options({ messages: [completed] }))).toBe(true);

    const answer = transcript.querySelector(".attest-chat__answer-content");
    expect(transcript.querySelector(".attest-chat__citation-blocks")).not.toBeNull();
    expect(answer?.querySelector(".attest-chat__message-copy")).not.toBeNull();
    expect(answer?.querySelector(".attest-chat__message-save-answer")).not.toBeNull();
    expect(answer?.querySelector(".attest-chat__message-append-answer")).not.toBeNull();
    expect(
      transcript.querySelector(".attest-chat__message-header .attest-chat__message-actions"),
    ).toBeNull();
    expect(transcript.querySelectorAll(".attest-chat__message-actions")).toHaveLength(1);
    expect(transcript.querySelector(".attest-chat__message-header")?.getAttribute("title")).toBe(
      "chat.message.tokens · 0.0 s",
    );
  });

  it("leaves the timeline untouched when a patch is limited to the answer and rebuilds it otherwise", () => {
    const transcript = document.createElement("div");
    const message = (content: string) =>
      ({
        role: "assistant",
        content,
        createdAt: "2026-01-01T00:00:00.000Z",
        researchProgress: {
          phase: "streaming",
          reasoning: {
            phase: "streaming",
            segments: [{ id: "thinking-1", kind: "summary", content: "Weighing the plan." }],
          },
          chain: [],
        },
      }) as never;
    renderChatTranscript(transcript, options({ messages: [message("A")] }));
    const timeline = transcript.querySelector(".attest-chat__research-progress-host")!;
    const node = timeline.firstElementChild;
    expect(node).not.toBeNull();

    patchActiveAssistantMessage(transcript, options({ messages: [message("AB")] }), {
      workflow: false,
    });
    expect(timeline.firstElementChild).toBe(node);
    expect(transcript.querySelector(".attest-chat__answer-content")?.textContent).toContain("AB");

    patchActiveAssistantMessage(transcript, options({ messages: [message("ABC")] }));
    expect(timeline.firstElementChild).not.toBe(node);
  });

  it("keeps readers at their position unless they are already near the transcript bottom", () => {
    const transcript = document.createElement("div");
    const message = { role: "user" as const, content: "Question", createdAt: "invalid" };
    Object.defineProperties(transcript, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 500 },
    });

    transcript.scrollTop = 390;
    renderChatTranscript(transcript, options({ messages: [message] }));
    expect(transcript.scrollTop).toBe(500);
    expect(transcript.querySelector(".attest-chat__message-time")?.textContent).toBe("");

    transcript.scrollTop = 120;
    renderChatTranscript(transcript, options({ messages: [message] }));
    expect(transcript.scrollTop).toBe(120);
  });
});
