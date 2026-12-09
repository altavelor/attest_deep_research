// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ContextDiagnostics, ResearchExecutionStrategy } from "@core/diagnostics";
import type { RunPromptSnapshot } from "@core/diagnosticsPromptTypes";
import {
  renderChatHtmlDocument,
  renderChatReport,
} from "@apps/obsidian/ui/diagnostics/view/chat/render";
import { MAX_PROMPT_LINES_SHOWN } from "@apps/obsidian/ui/diagnostics/view/chat/prompt";
import { answeredAt, askedAt, chatReportOf, finishedRun } from "../../support/chatReport";
import { createContainer, installObsidianDomHelpers, resetDom } from "../../support/domHarness";

const HOSTILE = '<script>alert("x")</script>';

function prompt(system: string | null, input: string, history = false): RunPromptSnapshot {
  return {
    system: system === null ? null : { text: system, chars: system.length },
    history: history ? { messages: 2, chars: 40 } : null,
    input: [{ role: "user", text: input, chars: input.length }],
  };
}

function run(
  executionStrategy: ResearchExecutionStrategy,
  saved?: RunPromptSnapshot,
  overrides: Partial<ContextDiagnostics> = {},
): ContextDiagnostics {
  return finishedRun({}, { executionStrategy, ...(saved ? { prompt: saved } : {}), ...overrides });
}

function chatOf(...runs: ContextDiagnostics[]): HTMLElement {
  const container = createContainer();
  renderChatReport(
    container,
    chatReportOf(
      runs.flatMap((saved, index) => [askedAt(index * 2), answeredAt(index * 2 + 1, saved)]),
    ),
  );
  return container;
}

function open(details: Element): void {
  (details as HTMLDetailsElement).open = true;
  details.dispatchEvent(new Event("toggle"));
}

function openAll(container: HTMLElement, keepClosed = ""): void {
  for (let pass = 0; pass < 4; pass += 1) {
    for (const details of container.querySelectorAll("details:not([open])")) {
      const title = details.querySelector("summary")?.textContent ?? "";
      if (!keepClosed || !title.startsWith(keepClosed)) open(details);
    }
  }
}

function occurrences(container: HTMLElement, needle: string): number {
  return (container.textContent ?? "").split(needle).length - 1;
}

const lines = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`).join("\n");

describe("chat report prompts window", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("draws each system prompt once at the start and only the changes of a later turn", () => {
    const container = chatOf(
      run("instant", prompt("POLICY\nclock 1", "context\nquestion one")),
      run("instant", prompt("POLICY\nclock 1", "context\nquestion two", true)),
      run("instant", prompt("POLICY\nclock 2", `context\n${lines(250, "extra ")}`)),
      run("thinking", prompt("THINK-POLICY", "think question")),
    );
    const starts = Array.from(container.querySelectorAll("main > .dr-prompts > details > summary"));

    expect(starts.map((start) => start.textContent)).toEqual([
      "instantas sent in turn 114 characters",
      "thinkingas sent in turn 412 characters",
    ]);
    expect(container.querySelector("main > .dr-prompts > h4")?.textContent).toBe("System prompts");
    expect(container.querySelectorAll("main > .dr-prompts > details[open]")).toHaveLength(0);
    expect(container.querySelectorAll(".dr-turn .dr-prompts")).toHaveLength(0);

    openAll(container, "Full text");

    expect(occurrences(container, "THINK-POLICY")).toBe(1);
    expect(container.querySelectorAll("main > .dr-prompts > details")).toHaveLength(2);
    const [, second, third] = Array.from(container.querySelectorAll("details.dr-turn"));
    const secondBlock = second.querySelector(".dr-prompts")!;
    expect(secondBlock.querySelector("summary")?.textContent).toBe("Prompt of this turn+1 line");
    expect(secondBlock.textContent).toContain(
      "Chat history carried: 2 messages · 40 characters (already in the chat)",
    );
    expect(secondBlock.querySelector(":scope > details > pre")?.textContent).toBe("question two");
    expect(secondBlock.textContent).toContain("+1 new line · 1 same as the previous turn");
    const full = secondBlock.querySelector("details details")!;
    expect(full.hasAttribute("open")).toBe(false);
    expect(full.querySelector("pre")).toBeNull();
    open(full);
    expect(full.textContent).toContain("Full text · 20 characters");
    expect(full.querySelector("pre")?.textContent).toBe("context\nquestion two");
    expect(second.textContent).not.toContain("System prompt changed");

    const thirdBlock = third.querySelector(".dr-prompts")!;
    expect(thirdBlock.textContent).toContain("System prompt changed: +1 line, −1 line");
    const shown = Array.from(
      thirdBlock.querySelectorAll(":scope > details > pre"),
      (pre) => pre.textContent ?? "",
    );
    expect(shown[0]).toBe("clock 2");
    expect(shown[1].split("\n")).toHaveLength(MAX_PROMPT_LINES_SHOWN);
    expect(thirdBlock.textContent).toContain(`+${250 - MAX_PROMPT_LINES_SHOWN} more lines`);
    open(thirdBlock.querySelector(":scope > details > details")!);
    expect(thirdBlock.querySelector(":scope > details > details pre")?.textContent).toContain(
      "extra 249",
    );
  });

  it("draws the system text of a Thinking turn once and keeps round-1 text only for a flow with its own prompt", () => {
    const thinking = {
      policyReason: "thinking-eligible",
      requiredTools: [],
      satisfiedTools: [],
      repairedTools: [],
      rounds: 2,
      totalCalls: 0,
      duplicateCalls: 0,
      duplicatedCost: false,
      phases: ["bootstrap", "research"],
    };
    const delta = (content: string[]) => [
      {
        round: 1,
        toolChoice: "auto",
        messages: content.map((text, index) => ({
          role: index === 0 ? "system" : "user",
          chars: text.length,
          content: text,
        })),
      },
      {
        round: 2,
        toolChoice: "auto",
        messages: [{ role: "tool", chars: 9, toolCallId: "call-2" }],
      },
    ];
    const container = chatOf(
      run("thinking", undefined, {
        thinking: { ...thinking, promptDeltas: delta(["SYSTEM-ONCE", "ask"]) },
      }),
      run("thinking", prompt("OWN-SYSTEM", "own ask"), {
        thinking: { ...thinking, promptDeltas: delta(["TRACE-SYSTEM", "TRACE-KEPT"]) },
      }),
    );

    openAll(container);

    expect(occurrences(container, "SYSTEM-ONCE")).toBe(1);
    const [fromRounds, own] = Array.from(container.querySelectorAll("details.dr-turn"));
    const [elidedRound, laterRound] = Array.from(fromRounds.querySelectorAll(".dr-trace-prompt"));
    expect(elidedRound.textContent).toContain("system · 11 chars");
    expect(elidedRound.textContent).not.toContain("ask");
    expect(laterRound.textContent).toContain("call-2");
    expect(own.querySelector(".dr-trace-prompt")?.textContent).toContain("TRACE-KEPT");
    expect(own.querySelector(".dr-trace-prompt")?.textContent).toContain("TRACE-SYSTEM");
  });

  it("keeps hostile system and input text as text in the window and escaped in the document", () => {
    const report = chatReportOf([
      askedAt(0),
      answeredAt(1, run("instant", prompt(HOSTILE, `ask ${HOSTILE}`))),
    ]);
    const container = createContainer();

    renderChatReport(container, report);
    openAll(container);

    expect(container.querySelector("script, style, img")).toBeNull();
    expect(container.querySelector("main > .dr-prompts pre")?.textContent).toBe(HOSTILE);
    expect(occurrences(container, HOSTILE)).toBe(3);
    const html = renderChatHtmlDocument(report);
    expect(html).not.toContain("<script");
    expect(html.match(/<style/g)).toHaveLength(1);
    expect(html.match(/&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/g)).toHaveLength(3);
    expect(html).toContain('<details><summary class="dr-lazy-title">Prompt of this turn');
  });

  it("notes a Deep Research turn and an old turn without a prompt and lists only the old turn as a gap", () => {
    const container = chatOf(
      run("instant", prompt("POLICY", "q")),
      run("instant"),
      run("deep-research"),
    );

    openAll(container);

    const [, old, research] = Array.from(container.querySelectorAll("details.dr-turn"));
    expect(old.textContent).toContain("Not recorded in this version: prompt of this run");
    expect(old.textContent).not.toContain("Deep Research turn");
    expect(research.textContent).toContain("Prompt not recorded for this Deep Research turn");
    expect(research.textContent).not.toContain("prompt of this run");
    const meta = Array.from(
      container.querySelectorAll(".dr-header .dr-meta"),
      (line) => line.textContent,
    );
    expect(meta).toContain("Prompt not recorded for turn 2");
  });
});
