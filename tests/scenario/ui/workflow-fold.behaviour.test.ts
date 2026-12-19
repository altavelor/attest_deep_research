// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, Component } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { formatStepDuration, WorkflowUiStore } from "@apps/obsidian/ui/chat/workflow";
import type { WorkflowRenderContext } from "@apps/obsidian/ui/chat/workflow";
import { disposeWorkflowNodes, renderWorkflowNodes } from "@apps/obsidian/ui/chat/workflowRenderer";
import type { ChainItem, ChatDisplayMessage } from "@core/conversation";
import type { ResearchMode } from "@core/research";
import { createContainer, resetDom } from "../../support/domHarness";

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

  it("keeps an opened Thinking block open through a full re-render", () => {
    store.setExpanded("m1", true);
    rerender();
    const details = host.querySelector<HTMLDetailsElement>("details[data-thinking-id='s1']")!;
    expect(details.open).toBe(false);

    details.open = true;
    details.dispatchEvent(new Event("toggle"));
    rerender();

    expect(host.querySelector<HTMLDetailsElement>("details[data-thinking-id='s1']")?.open).toBe(
      true,
    );
  });
});
