// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, Component } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { formatStepDuration, WorkflowUiStore } from "@apps/obsidian/ui/chat/workflow";
import type { WorkflowRenderContext } from "@apps/obsidian/ui/chat/workflow";
import { disposeWorkflowNodes, renderWorkflowNodes } from "@apps/obsidian/ui/chat/workflowRenderer";
import type { ChainItem, ChatDisplayMessage } from "@core/conversation";
import type { ResearchMode } from "@core/research";
import { renderChatTranscript } from "@apps/obsidian/ui/chat/ChatTranscript";
import { createContainer, resetDom } from "../../support/domHarness";
import { transcriptOptions } from "../../support/transcriptOptions";

const t = createTranslator("en").t;
const duration = formatStepDuration(21_000, "en");

const call = (id: string, status: "complete" | "failed"): ChainItem => ({
  kind: "tool-call",
  id,
  name: "search_web",
  label: "Search the web",
  status,
  args: { query: id },
});

const longThinking = Array.from({ length: 6 }, (_, index) => `Step ${index}`).join("\n");

function run(
  chain: ChainItem[],
  options: {
    phase?: "streaming" | "complete" | "interrupted";
    durationMs?: number;
    mode?: ResearchMode;
  } = {},
): ChatDisplayMessage {
  const phase = options.phase ?? "complete";
  return {
    id: "m1",
    role: "assistant",
    content: "Answer",
    createdAt: "2026-01-01T00:00:00.000Z",
    researchProgress: {
      phase,
      ...(options.mode ? { mode: options.mode } : {}),
      disclosure: "auto",
      view: "expanded",
      reasoning: {
        phase,
        segments: [],
        ...(options.durationMs === undefined ? {} : { durationMs: options.durationMs }),
      },
      checkpoints: [],
      chain,
    },
  };
}

const fourSteps: ChainItem[] = [
  { kind: "reasoning", segmentId: "s1", content: longThinking },
  call("a", "complete"),
  call("b", "complete"),
  call("c", "failed"),
];

let host: HTMLElement;
let store: WorkflowUiStore;
let renders: number;
let message: ChatDisplayMessage;

function context(overrides: Partial<WorkflowRenderContext> = {}): WorkflowRenderContext {
  return {
    app: new App(),
    markdownContext: new Component(),
    isDebugMode: false,
    t,
    onOpenToolOutput: () => {},
    uiStore: store,
    foldFinished: true,
    requestRender: () => {
      renders += 1;
      rerender();
    },
    ...overrides,
  };
}

function rerender(overrides: Partial<WorkflowRenderContext> = {}): void {
  disposeWorkflowNodes(host);
  host.empty();
  renderWorkflowNodes(host, message, context(overrides));
}

function summary(): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>("button.attest-chat__workflow-summary");
}

function nodes(): number {
  return host.querySelectorAll(".attest-chat__workflow-node").length;
}

beforeEach(() => {
  host = createContainer();
  host.classList.add("attest-chat__transcript");
  store = new WorkflowUiStore();
  renders = 0;
  message = run(fourSteps, { durationMs: 21_000 });
});

afterEach(() => {
  resetDom();
});

describe("finished run fold", () => {
  it("folds to one summary row that expands on click, stays expanded through the store and folds again once cleared", () => {
    rerender();

    expect(summary()?.textContent).toBe(`Worked for ${duration} · Steps: 4 · Failed: 1`);
    expect(summary()?.querySelector(".attest-chat__workflow-summary-failed")?.textContent).toBe(
      "Failed: 1",
    );
    expect(summary()?.getAttribute("aria-expanded")).toBe("false");
    expect(nodes()).toBe(1);

    summary()!.click();

    expect(renders).toBe(1);
    expect(document.activeElement).toBe(summary());
    expect(summary()?.getAttribute("aria-expanded")).toBe("true");
    expect(nodes()).toBe(5);
    expect(host.querySelectorAll("[data-tool-id]")).toHaveLength(3);

    rerender();
    expect(nodes()).toBe(5);

    summary()!.click();
    expect(nodes()).toBe(1);

    summary()!.click();
    store.clear();
    rerender();
    expect(nodes()).toBe(1);
  });

  it("renders as before while streaming, without steps, in an Instant run and when folding is off", () => {
    message = run(fourSteps, { phase: "streaming" });
    rerender();
    expect(summary()).toBeNull();
    expect(nodes()).toBeGreaterThan(4);

    message = run([
      { kind: "checkpoint", id: "c1", round: 1, content: "Note", status: "complete" },
    ]);
    rerender();
    expect(summary()).toBeNull();
    expect(host.querySelector(".attest-chat__workflow-node--summary")).not.toBeNull();

    message = run([], { mode: "instant" });
    rerender();
    expect(host.querySelector(".attest-chat__workflow")).toBeNull();

    message = run(fourSteps, { durationMs: 21_000 });
    rerender({ foldFinished: false });
    expect(summary()).toBeNull();
    expect(host.querySelectorAll("[data-tool-id]")).toHaveLength(3);
  });

  it("reads Stopped for an interrupted run and drops the duration when none was recorded", () => {
    message = run(fourSteps, { phase: "interrupted", durationMs: 14_000 });
    rerender();
    expect(summary()?.textContent).toBe(
      `Stopped after ${formatStepDuration(14_000, "en")} · Steps: 4 · Failed: 1`,
    );

    message = run(fourSteps, { phase: "interrupted" });
    rerender();
    expect(summary()?.textContent).toBe("Stopped · Steps: 4 · Failed: 1");

    message = run([call("a", "complete")]);
    rerender();
    expect(summary()?.textContent).toBe("Worked · Steps: 1");
  });

  it("remembers each run's finished or active Thinking block separately, open and closed, when runs share a segment id", () => {
    const other = createContainer();
    const third = createContainer();
    const second = {
      ...run([{ kind: "reasoning", segmentId: "s1", content: longThinking }], {
        phase: "streaming",
      }),
      id: "m2",
    };
    store.setExpanded("m1", true);
    store.setExpanded("m2", true);
    store.setExpanded("m3", true);
    const draw = () => {
      for (const [target, shown] of [
        [host, message],
        [other, second],
        [third, { ...message, id: "m3" }],
      ] as const) {
        disposeWorkflowNodes(target);
        target.empty();
        renderWorkflowNodes(target, shown, context());
      }
    };
    const details = (target: HTMLElement) =>
      target.querySelector<HTMLDetailsElement>("details[data-thinking-id='s1']")!;
    const toggle = (target: HTMLElement, open: boolean) => {
      details(target).open = open;
      details(target).dispatchEvent(new Event("toggle"));
      draw();
    };
    draw();
    expect(details(host).open).toBe(false);

    toggle(host, true);
    expect(details(host).open).toBe(true);
    expect(details(other).open).toBe(false);
    expect(details(third).open).toBe(false);

    toggle(other, true);
    toggle(third, true);
    toggle(host, false);
    expect(details(host).open).toBe(false);
    expect(details(other).open).toBe(true);
    expect(details(third).open).toBe(true);
  });

  it("stops writing to the store once the timeline is disposed", () => {
    store.setExpanded("m1", true);
    rerender();
    const button = summary()!;
    const details = host.querySelector<HTMLDetailsElement>("details[data-thinking-id='s1']")!;
    disposeWorkflowNodes(host);

    details.open = true;
    details.dispatchEvent(new Event("toggle"));
    button.click();

    expect(store.isThinkingOpen("m1\u0000s1")).toBe(false);
    expect(store.isExpanded("m1")).toBe(true);
    expect(renders).toBe(0);
  });

  it("forgets a toggle when the host does not render again", () => {
    rerender({ requestRender: () => {} });

    summary()!.click();

    expect(store.isExpanded("m1")).toBe(true);
    expect(store.toggledScope()).toBeUndefined();
  });
});

describe("transcript wiring of the fold", () => {
  function transcriptWith(
    foldFinishedRuns: boolean,
  ): [HTMLElement, ReturnType<typeof transcriptOptions>] {
    const transcript = host.createDiv({ cls: "attest-chat__transcript" });
    const options = {
      ...transcriptOptions({ messages: [message] }, () => {}),
      app: new App(),
      t,
      isDebugMode: false,
      foldFinishedRuns,
      workflowUiStore: store,
      requestRender: () => renderChatTranscript(transcript, options),
    };
    renderChatTranscript(transcript, options);
    return [transcript, options];
  }

  it("folds a finished run when the view turns folding on and leaves it unfolded otherwise", () => {
    const [folded] = transcriptWith(true);
    expect(folded.querySelectorAll(".attest-chat__workflow-summary")).toHaveLength(1);
    expect(folded.querySelectorAll("[data-tool-id]")).toHaveLength(0);

    const [open] = transcriptWith(false);
    expect(open.querySelectorAll(".attest-chat__workflow-summary")).toHaveLength(0);
  });

  it("keeps the scroll offset of the transcript when a summary is toggled", () => {
    const [transcript] = transcriptWith(true);
    Object.defineProperty(transcript, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(transcript, "clientHeight", { configurable: true, value: 400 });
    transcript.scrollTop = 580;

    transcript.querySelector<HTMLButtonElement>(".attest-chat__workflow-summary")!.click();

    expect(transcript.scrollTop).toBe(580);
    expect(store.toggledScope()).toBeUndefined();
  });

  it("forgets a toggle when the render fails or has nothing to draw", () => {
    const [transcript, options] = transcriptWith(true);
    store.markToggled("m1");
    const failing = {
      ...options,
      t: () => {
        throw new Error("render failed");
      },
    };

    expect(() => renderChatTranscript(transcript, failing)).toThrow("render failed");
    expect(store.toggledScope()).toBeUndefined();

    store.markToggled("m1");
    renderChatTranscript(transcript, { ...options, messages: [] });
    expect(store.toggledScope()).toBeUndefined();
  });
});
