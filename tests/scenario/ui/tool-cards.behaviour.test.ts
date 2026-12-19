// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, Component } from "obsidian";

import { createTranslator } from "@adapters/i18n";
import { disposeWorkflowNodes, renderWorkflowNodes } from "@apps/obsidian/ui/chat/workflowRenderer";
import {
  interruptLastAssistantProgress,
  type ChainItem,
  type ChatDisplayMessage,
} from "@core/conversation";
import {
  advanceTime,
  createContainer,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";

const t = createTranslator("en").t;

const fetchCall: Extract<ChainItem, { kind: "tool-call" }> = {
  kind: "tool-call",
  id: "fetch",
  name: "fetch_web_page",
  label: "Read pages",
  status: "pending",
  args: { resultIds: ["r1", "r2", "r3"] },
  fetchTargets: ["alpha.example", "beta.example", "gamma.example"],
};

function streamingFetch(item = fetchCall): ChatDisplayMessage {
  return {
    role: "assistant",
    content: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    researchProgress: {
      phase: "streaming",
      disclosure: "auto",
      view: "expanded",
      reasoning: { phase: "complete", segments: [] },
      checkpoints: [],
      chain: [item],
    },
  };
}

function render(host: HTMLElement, message: ChatDisplayMessage): HTMLElement {
  renderWorkflowNodes(host, message, {
    app: new App(),
    markdownContext: new Component(),
    isDebugMode: false,
    t,
    onOpenToolOutput: () => {},
  });
  return host.querySelector<HTMLElement>(".attest-chat__tool-cards")!;
}

let transcript: HTMLElement;

beforeEach(() => {
  useDomFakeTimers();
  transcript = createContainer();
});

afterEach(() => {
  disposeWorkflowNodes(transcript);
  restoreDomTimers();
  resetDom();
});

describe("web tool cards", () => {
  it("continues staggered loading pulses across rebuilds without a timer", async () => {
    const message = streamingFetch();
    const delays = (row: HTMLElement): string[] =>
      Array.from(
        row.querySelectorAll<HTMLElement>(".attest-chat__tool-card--loading"),
        (card) => card.style.animationDelay,
      );

    await advanceTime(950);
    const row = render(transcript, message);
    expect(row.getAttribute("role")).toBe("group");
    expect(row.getAttribute("aria-label")).toBe(
      "In progress: alpha.example, beta.example, gamma.example",
    );
    expect(delays(row)).toEqual(["-950ms", "-800ms", "-650ms"]);
    expect(pendingTimerCount()).toBe(0);

    disposeWorkflowNodes(transcript);
    transcript.empty();
    await advanceTime(100);
    expect(delays(render(transcript, message))).toEqual(["-50ms", "-900ms", "-750ms"]);
    expect(pendingTimerCount()).toBe(0);
  });

  it("renders success and failure for pages of the same call", () => {
    const row = render(
      transcript,
      streamingFetch({
        ...fetchCall,
        status: "complete",
        resultJson: JSON.stringify({
          pages: [
            { ok: true, finalUrl: "https://alpha.example/a" },
            { ok: false },
            { ok: true, finalUrl: "https://alpha.example/b" },
          ],
        }),
      }),
    );

    expect(row.getAttribute("aria-label")).toBe("2 done, 1 failed");
    expect(Array.from(row.children, (card) => card.textContent)).toEqual([
      "alpha.example",
      "beta.example",
      "alpha.example",
    ]);
    expect(row.children[0]?.matches(".attest-chat__tool-card--ok")).toBe(true);
    expect(row.children[1]?.matches(".attest-chat__tool-card--failed")).toBe(true);
    expect(row.children[2]?.matches(".attest-chat__tool-card--ok")).toBe(true);
    expect(row.querySelectorAll(".attest-chat__tool-card--loading")).toHaveLength(0);
  });

  it("keeps the fetched hosts visible without motion when the run is stopped", () => {
    const [stopped] = interruptLastAssistantProgress([streamingFetch()]);
    const row = render(transcript, stopped!);
    const cards = Array.from(row.querySelectorAll<HTMLElement>(".attest-chat__tool-card--stopped"));

    expect(cards.map((card) => card.textContent)).toEqual(fetchCall.fetchTargets);
    expect(cards.map((card) => card.style.animationDelay)).toEqual(["", "", ""]);
    expect(row.querySelectorAll(".attest-chat__tool-card--loading")).toHaveLength(0);
  });
});
