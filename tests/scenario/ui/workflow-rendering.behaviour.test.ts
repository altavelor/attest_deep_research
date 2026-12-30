// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Component, MarkdownRenderer } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { disposeChatTranscript, renderChatTranscript } from "@apps/obsidian/ui/chat/ChatTranscript";
import {
  createWorkflowIcon,
  RING_PERIOD_MS,
  WAVE_PERIOD_MS,
  renderWorkflowTimeline,
  toSubAgentWorkflowModel,
  type WorkflowIconKey,
} from "@apps/obsidian/ui/chat/workflow";
import {
  captureWorkflowUiState,
  disposeWorkflowNodes,
  renderWorkflowNodes,
} from "@apps/obsidian/ui/chat/workflowRenderer";
import {
  finalizeLastAssistantReasoning,
  interruptLastAssistantProgress,
  nextChainToolCallStart,
  startAssistantProgress,
} from "@core/conversation";
import type { ChainItem, ChatDisplayMessage } from "@core/conversation";
import type { ResearchMode } from "@core/research";
import {
  advanceTime,
  createContainer,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";
import type { Component as StubComponent } from "../../support/obsidian";
import { transcriptOptions } from "../../support/transcriptOptions";

const t = createTranslator("en").t;

function streaming(
  chain: ChainItem[],
  finalizing = false,
  mode?: ResearchMode,
): ChatDisplayMessage {
  return {
    role: "assistant",
    content: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    researchProgress: {
      phase: "streaming",
      ...(mode ? { mode } : {}),
      disclosure: "auto",
      view: "expanded",
      reasoning: { phase: "streaming", segments: [] },
      checkpoints: finalizing
        ? [{ id: "c1", round: 1, content: "Wrapping up", status: "finalizing" }]
        : [],
      chain,
    },
  };
}

function lastMessage(messages: ChatDisplayMessage[]): ChatDisplayMessage {
  const message = messages.at(-1);
  if (!message) throw new Error("The reducer produced no assistant message.");
  return message;
}

function render(host: HTMLElement, message: ChatDisplayMessage, locale?: string): boolean {
  return renderWorkflowNodes(host, message, {
    app: new App(),
    markdownContext: new Component(),
    isDebugMode: false,
    t,
    onOpenToolOutput: () => {},
    ...(locale ? { locale } : {}),
  });
}

function expectMarker(
  host: HTMLElement,
  nodeSelector: string,
  tone: string,
  key: WorkflowIconKey,
): void {
  const marker = host.querySelector(`${nodeSelector} > .attest-chat__workflow-marker`);
  const expectedIcon = createWorkflowIcon(document.createElement("div"), key);

  expect(marker?.classList.contains(`attest-chat__workflow-marker--${tone}`)).toBe(true);
  const icon = marker?.querySelector("svg")?.cloneNode(true) as SVGElement | undefined;
  if (key === "ring") {
    icon?.classList.remove("attest-chat__workflow-icon--ring");
    icon?.removeAttribute("style");
  }
  expect(icon?.isEqualNode(expectedIcon)).toBe(true);
}

const searchCall: ChainItem = {
  kind: "tool-call",
  id: "search",
  name: "search_web",
  label: "Search the web",
  status: "complete",
  args: { query: "obsidian" },
  resultJson: JSON.stringify({
    value: {
      results: [
        { resultId: "r1", url: "https://alpha.example/a" },
        { resultId: "r2", url: "https://beta.example/b" },
      ],
    },
  }),
};

const pendingFetch: ChainItem = {
  kind: "tool-call",
  id: "fetch",
  name: "fetch_web_page",
  label: "Read pages",
  status: "pending",
  args: { resultIds: ["r1", "r2"] },
};

let container: HTMLElement;

beforeEach(() => {
  useDomFakeTimers();
  container = createContainer();
  container.classList.add("attest-chat__transcript");
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreDomTimers();
  resetDom();
});

describe("workflow node markers", () => {
  it("shows a ring for active reasoning and brackets for past reasoning", () => {
    expect(
      render(
        container,
        streaming([
          { kind: "reasoning", segmentId: "s1", content: "Planning" },
          searchCall,
          { kind: "reasoning", segmentId: "s2", content: "Reading the results" },
        ]),
      ),
    ).toBe(true);

    expectMarker(
      container,
      ".attest-chat__workflow-node--thinking:first-child",
      "thinking",
      "reasoning",
    );
    expectMarker(container, ".attest-chat__workflow-node--thinking:last-child", "thinking", "ring");
    expect(
      container.querySelector(".attest-chat__thinking-summary .attest-chat__wave")?.textContent,
    ).toBe("Thinking");
  });

  it("renders every reasoning node collapsed with its token estimate and the caret last", () => {
    const chain: ChainItem[] = [
      { kind: "reasoning", segmentId: "s0", content: "" },
      { kind: "reasoning", segmentId: "blank", content: " \n " },
      { kind: "reasoning", segmentId: "s1", content: "x".repeat(6000) },
      searchCall,
      { kind: "reasoning", segmentId: "s2", content: "Plan A" },
    ];
    const summaryOf = (id: string): HTMLElement =>
      container.querySelector<HTMLElement>(`details[data-thinking-id='${id}'] > summary`)!;
    const parts = (id: string): Array<string | undefined> =>
      Array.from(summaryOf(id).children, (child) => child.textContent ?? undefined);
    const withLocale = (locale?: string): void => {
      container.empty();
      renderWorkflowNodes(container, streaming(chain), {
        app: new App(),
        markdownContext: new Component(),
        isDebugMode: false,
        t,
        onOpenToolOutput: () => {},
        ...(locale ? { locale } : {}),
      });
    };

    withLocale();

    expect(
      Array.from(container.querySelectorAll<HTMLDetailsElement>("details"), (el) => el.open),
    ).toEqual([false, false, false, false]);
    expect(parts("s0")).toEqual(["Thinking", ""]);
    expect(parts("blank")).toEqual(["Thinking", ""]);
    expect(parts("s1")).toEqual(["Thinking", "1,500 tokens", ""]);
    expect(parts("s2")).toEqual(["Thinking", "2 tokens", ""]);
    expect(summaryOf("s1").firstElementChild?.classList.contains("attest-chat__wave")).toBe(false);
    expect(summaryOf("s2").firstElementChild?.classList.contains("attest-chat__wave")).toBe(true);
    for (const id of ["s0", "s1", "s2"]) {
      expect(
        summaryOf(id).lastElementChild?.classList.contains("attest-chat__thinking-caret"),
      ).toBe(true);
    }
    expect(container.querySelector("details[data-thinking-id='s1']")?.textContent).toContain("xxx");

    withLocale("de");
    expect(parts("s1")[1]).toBe("1.500 tokens");
  });

  it("shows each pending or complete tool's icon in the tool tone", () => {
    const pendingSearch = {
      ...searchCall,
      id: "pending-search",
      status: "pending",
      phase: "Searching",
    } as const;
    render(container, streaming([searchCall, { ...pendingFetch, durationMs: 900 }, pendingSearch]));

    expectMarker(container, '[data-tool-id="search"]', "tool", "search");
    expectMarker(container, '[data-tool-id="fetch"]', "tool", "fetch-page");
    expect(
      container.querySelector('[data-tool-id="fetch"] .attest-chat__tool-duration'),
    ).toBeNull();
    expect(
      container.querySelector('[data-tool-id="search"] .attest-chat__tool-intent')
        ?.childElementCount,
    ).toBe(0);
    expect(
      container.querySelector('[data-tool-id="fetch"] .attest-chat__tool-intent.attest-chat__wave'),
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-tool-id="pending-search"] .attest-chat__tool-intent.attest-chat__wave',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-tool-id="pending-search"] .attest-chat__tool-phase')
        ?.childElementCount,
    ).toBe(0);
  });

  it("keeps every animated timeline label plain for Arabic", () => {
    const pendingSearch = { ...searchCall, id: "pending", status: "pending" } as const;
    render(
      container,
      streaming([pendingSearch, { kind: "reasoning", segmentId: "s1", content: "Plan" }]),
      "ar",
    );
    expect(container.querySelector(".attest-chat__thinking-summary")?.textContent).toContain(
      "Thinking",
    );
    expect(
      container.querySelector("[data-tool-id='pending'] .attest-chat__tool-intent"),
    ).not.toBeNull();
    expect(container.querySelector(".attest-chat__wave")).toBeNull();

    container.empty();
    render(container, streaming([]), "ar");
    expect(container.querySelector(".attest-chat__workflow-node--thinking-active")).not.toBeNull();
    expect(container.querySelector(".attest-chat__wave")).toBeNull();
  });

  it("shows a failed marker for errors and a dot for unknown tools", () => {
    render(
      container,
      streaming([
        { ...searchCall, status: "failed" },
        { ...pendingFetch, name: "unknown_tool" },
      ]),
    );

    expectMarker(container, '[data-tool-id="search"]', "failed", "failed");
    expectMarker(container, '[data-tool-id="fetch"]', "tool", "dot");
  });

  it("shows a stopped marker with no active effects for interrupted tools", () => {
    const message = streaming([
      searchCall,
      { ...pendingFetch, phase: "Reading", startedAtMs: 1000, durationMs: 900 },
    ]);
    render(container, lastMessage(interruptLastAssistantProgress([message], 2000)));

    const selector = '[data-tool-id="fetch"].attest-chat__workflow-node--stopped';
    expectMarker(container, selector, "stopped", "stopped");
    const stopped = container.querySelector(selector);
    expect(stopped?.matches(".attest-chat__workflow-node--pending")).toBe(false);
    expect(
      stopped?.querySelector(
        ".attest-chat__wave, .attest-chat__tool-card--loading, .attest-chat__tool-phase, .attest-chat__tool-duration",
      ),
    ).toBeNull();
  });

  it("shows the duration after the intent for finished tools with a recorded time", () => {
    const message = streaming([
      { ...searchCall, durationMs: 1234 },
      { ...pendingFetch, status: "failed", durationMs: 14_000 },
      { ...searchCall, id: "old" },
    ]);
    const options = transcriptOptions(
      { messages: finalizeLastAssistantReasoning([message]) },
      () => {},
    );
    for (const [locale, expected] of [
      [undefined, ["1.2 s", "14 s"]],
      ["ru", ["1,2 с", "14 с"]],
    ] as const) {
      renderChatTranscript(container, { ...options, locale });
      expect(
        [
          ...container.querySelectorAll(".attest-chat__tool-intent + .attest-chat__tool-duration"),
        ].map((duration) => duration.textContent),
      ).toEqual(expected);
    }
    disposeChatTranscript(container);
  });

  it("shows the finalizing icon in the done tone", () => {
    render(container, streaming([searchCall], true));

    const node = container.querySelector<HTMLElement>(".attest-chat__workflow-node--finalizing");
    expect(node?.classList.contains("attest-chat__workflow-node--thinking-active")).toBe(true);
    expect(
      node?.querySelector(".attest-chat__workflow-heading .attest-chat__wave")?.textContent,
    ).toBe("Finalizing");
    expectMarker(container, ".attest-chat__workflow-node--finalizing", "done", "finalizing");
  });

  it("keeps the workflow list as the root of the rendered nodes", () => {
    render(container, streaming([searchCall]));

    const list = container.querySelector<HTMLElement>(".attest-chat__workflow");
    expect(list?.parentElement).toBe(container);
    expect(list?.querySelector(".attest-chat__workflow-node--tool")).not.toBeNull();
  });
});

describe("early workflow indicator per research mode", () => {
  function startedIn(mode: ResearchMode): ChatDisplayMessage {
    return lastMessage(startAssistantProgress([], mode));
  }

  it("renders no workflow block while an Instant run streams", () => {
    expect(render(container, startedIn("instant"))).toBe(false);

    expect(container.querySelector(".attest-chat__workflow")).toBeNull();
    expect(container.textContent).not.toContain("Thinking");
  });

  it("renders no workflow block once an Instant run completes", () => {
    const completed = lastMessage(
      finalizeLastAssistantReasoning(startAssistantProgress([], "instant")),
    );

    expect(completed.researchProgress?.phase).toBe("complete");
    expect(render(container, completed)).toBe(false);
    expect(container.textContent).not.toContain("Thinking");
  });

  it("shows the Thinking indicator before the first event of a Thinking run", () => {
    expect(render(container, startedIn("thinking"))).toBe(true);

    expectMarker(container, ".attest-chat__workflow-node--thinking-active", "thinking", "ring");
    expect(container.querySelector("svg.attest-chat__workflow-icon--ring")).not.toBeNull();
    expect(
      container.querySelector(".attest-chat__workflow-heading .attest-chat__wave")?.textContent,
    ).toBe("Thinking");
  });

  it("shows the Thinking indicator before the first event of a Deep Research run", () => {
    expect(render(container, startedIn("deep-research"))).toBe(true);
    expect(container.textContent).toContain("Thinking");
  });

  it("shows the Thinking indicator for chats saved before the mode was recorded", () => {
    expect(render(container, streaming([]))).toBe(true);
    expect(container.textContent).toContain("Thinking");
  });

  it("keeps the Finalizing indicator of a Thinking run that produced chain nodes", () => {
    expect(render(container, streaming([searchCall], true, "thinking"))).toBe(true);
    expect(container.querySelector(".attest-chat__workflow-node--finalizing")).not.toBeNull();
  });

  it("keeps the legacy order and Finalizing indicator of a Thinking run without chain nodes", () => {
    const legacy = (status: "finalizing" | "streaming"): ChatDisplayMessage => {
      const message = streaming([], false, "thinking");
      const progress = message.researchProgress!;
      progress.reasoning.segments = [
        { id: "s1", kind: "text", content: "Plan A" },
        { id: "s2", kind: "text", content: "Plan B" },
      ];
      progress.checkpoints = [
        { id: "c0", round: 0, content: "Interrupted note", status: "interrupted" },
        { id: "c1", round: 1, content: "Wrapping up", status },
      ];
      return message;
    };
    const nodeTexts = (): string[] =>
      Array.from(
        container.querySelectorAll(".attest-chat__workflow > .attest-chat__workflow-node"),
        (el) => el.textContent ?? "",
      );

    expect(render(container, legacy("finalizing"))).toBe(true);
    expect(nodeTexts()).toEqual([
      "Thinking2 tokensPlan A",
      "Thinking2 tokensPlan B",
      "Interrupted note",
      "Finalizing",
    ]);

    container.empty();
    render(container, legacy("streaming"));
    expect(nodeTexts()).toEqual([
      "Thinking2 tokensPlan A",
      "Thinking2 tokensPlan B",
      "Interrupted note",
      "Wrapping up",
    ]);
  });

  it("keeps nodes and indicator when a Thinking run falls back to Instant", () => {
    const fallback = lastMessage(
      nextChainToolCallStart(
        startAssistantProgress([], "thinking"),
        "search",
        "search_web",
        "Search the web",
      ),
    );

    expect(render(container, fallback)).toBe(true);
    expect(container.querySelector(".attest-chat__workflow-node--tool")).not.toBeNull();
    expect(container.textContent).toContain("Thinking");
  });
});

describe("demoted checkpoint nodes", () => {
  it("renders a chain checkpoint as a summary node", () => {
    const message = streaming([
      { kind: "checkpoint", id: "c1", round: 1, content: "Narration", status: "complete" },
    ]);

    expect(render(container, message)).toBe(true);
    expectMarker(container, ".attest-chat__workflow-node--summary", "thinking", "checkpoint");
  });
});

describe("cards of a pending fetch", () => {
  it("shows each host resolved from the earlier search results", () => {
    const fetch = { ...pendingFetch, args: { resultIds: ["unknown", "r1", "r2"] } };
    render(container, streaming([searchCall, fetch]));

    const cards = container.querySelectorAll(
      '[data-tool-id="fetch"] .attest-chat__tool-card--loading',
    );
    expect(Array.from(cards, (card) => card.textContent)).toEqual([
      "alpha.example",
      "beta.example",
    ]);

    disposeWorkflowNodes(container);
    container.empty();
    render(
      container,
      streaming([
        searchCall,
        {
          ...fetch,
          status: "complete",
          resultJson: JSON.stringify({
            pages: [
              { ok: false, resultId: "unknown" },
              { ok: false, resultId: "r1" },
              { ok: true, resultId: "r2", url: "https://beta.example/b" },
            ],
          }),
        },
      ]),
    );
    const failures = container.querySelectorAll(
      '[data-tool-id="fetch"] .attest-chat__tool-card--failed',
    );
    expect(Array.from(failures, (card) => card.textContent)).toEqual(["#1", "alpha.example"]);
  });
});

describe("workflow timeline lifecycle", () => {
  it("continues the ring and character phases when rebuilding the same timeline", async () => {
    const model = streaming([]);
    const ringSelector = "svg.attest-chat__workflow-icon--ring";
    const letterSelector = ".attest-chat__wave > span:nth-child(2)";
    const delay = (selector: string): number =>
      Number.parseInt(
        container.querySelector<HTMLElement | SVGElement>(selector)!.style.animationDelay,
        10,
      );

    await advanceTime(RING_PERIOD_MS - 8);
    render(container, model);
    const ringBefore = delay(ringSelector);
    const letterBefore = delay(letterSelector);

    disposeWorkflowNodes(container);
    container.empty();
    await advanceTime(16);
    render(container, model);

    expect((RING_PERIOD_MS + ringBefore - delay(ringSelector)) % RING_PERIOD_MS).toBe(16);
    expect((WAVE_PERIOD_MS + letterBefore - delay(letterSelector)) % WAVE_PERIOD_MS).toBe(16);
  });

  it("keeps scroll and expansion across an update and releases everything on dispose", async () => {
    const pendingWrites: Array<() => void> = [];
    vi.spyOn(MarkdownRenderer, "render").mockImplementation((_app, markdown, el) => {
      pendingWrites.push(() => {
        el.textContent = markdown;
      });
      return Promise.resolve();
    });
    const markdownContext = new Component();
    const onOpenToolOutput = vi.fn();
    const context = { app: new App(), markdownContext, isDebugMode: true, t, onOpenToolOutput };
    const host = container.createDiv();
    const longThinking = Array.from({ length: 6 }, (_, i) => `Step ${i}`).join("\n");
    const first = streaming([
      { kind: "reasoning", segmentId: "s1", content: longThinking },
      searchCall,
      pendingFetch,
    ]);
    container.scrollTop = 40;
    const composer = container.createEl("input");

    renderWorkflowNodes(host, first, context);
    composer.focus();
    pendingWrites.splice(0).forEach((write) => write());
    await Promise.resolve();
    expect(host.querySelector(".attest-chat__thinking")?.textContent).toContain("Step 0");
    host.querySelector<HTMLDetailsElement>("details[data-thinking-id='s1']")!.open = true;
    const uiState = captureWorkflowUiState(host);
    disposeWorkflowNodes(host);
    host.empty();
    renderWorkflowNodes(
      host,
      streaming([...first.researchProgress!.chain, searchCall]),
      context,
      uiState,
    );

    expect(host.querySelector<HTMLDetailsElement>("details[data-thinking-id='s1']")?.open).toBe(
      true,
    );
    expect(container.scrollTop).toBe(40);
    expect(container.contains(host)).toBe(true);
    expect(document.activeElement).toBe(composer);
    expect(pendingTimerCount()).toBe(0);
    const staleText = host.querySelector<HTMLElement>(
      ".attest-chat__thinking .attest-chat__workflow-text",
    )!;
    const cell = host.querySelector<HTMLElement>(".attest-chat__tool-cell")!;

    disposeWorkflowNodes(container);
    disposeWorkflowNodes(container);
    pendingWrites.splice(0).forEach((write) => write());
    await Promise.resolve();
    cell.click();
    await advanceTime(5_000);

    expect(staleText.textContent).toBe("");
    expect(onOpenToolOutput).not.toHaveBeenCalled();
    expect(pendingTimerCount()).toBe(0);
    expect((markdownContext as unknown as StubComponent).registrationCount()).toBe(0);
  });
});

describe("sub-agent lifetime", () => {
  it("separates runs and attempts once between groups and keeps the safe child badge", () => {
    const call = (id: string, sequence: number, runId: string, round: number) => ({
      id,
      sessionId: "s",
      runId,
      name: "search_index",
      label: "Search",
      sequence,
      round,
      status: "complete" as const,
      startedAt: "2026-01-01T00:00:00.000Z",
      payloadState: "captured" as const,
      resultJson: JSON.stringify({ diagnostics: { usedKeywordFallback: true } }),
      badge: { text: "child badge" },
    });
    renderWorkflowTimeline(
      container,
      toSubAgentWorkflowModel(
        "s",
        [
          call("a", 0, "run-1", 1),
          call("b", 1, "run-1", 1),
          call("c", 2, "run-1", 2),
          call("d", 3, "run-2", 1),
        ],
        "complete",
      ),
      {
        app: new App(),
        markdownContext: new Component(),
        isDebugMode: false,
        t,
        onOpenToolOutput: () => {},
      },
    );

    const rows = Array.from(
      container.querySelectorAll(".attest-chat__workflow > *"),
      (el) => el.getAttribute("data-tool-id") ?? el.textContent,
    );
    expect(rows).toEqual(["a", "b", "Run 1 · attempt 2", "c", "Run 2 · attempt 1", "d"]);
    expect(container.querySelector(".attest-chat__tool-badge")?.textContent).toBe("child badge");
  });
});
