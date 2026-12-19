// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AnswerReveal } from "@apps/obsidian/ui/chat/AnswerReveal";
import { applyTailFade } from "@apps/obsidian/ui/chat/tailFade";
import { TAIL_CHARS } from "@core/chat/answerReveal";
import type { ChatDisplayMessage } from "@core/conversation";
import {
  createContainer,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";

beforeEach(useDomFakeTimers);
afterEach(() => {
  restoreDomTimers();
  resetDom();
});

function streaming(content: string, extra: Partial<ChatDisplayMessage> = {}): ChatDisplayMessage {
  return {
    id: "answer-1",
    role: "assistant",
    content,
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

function fadedAnswer(): HTMLElement {
  const answer = createContainer().createEl("p");
  answer.innerHTML =
    'Hello <strong>wor</strong>ld <code>x</code><button class="attest-chat__citation-anchor">1</button>' +
    '<span data-attest-verbatim>raw</span><div class="attest-chat__answer-artifact-slot">chart</div>';
  return answer;
}

describe("answer tail fade", () => {
  it("dims the newest visible characters across inline elements and leaves code, anchors and verbatim text whole", () => {
    const answer = fadedAnswer();
    const text = answer.textContent;

    applyTailFade(answer, { tail: 6, offset: 0 });

    const faded = [...answer.querySelectorAll<HTMLElement>(".attest-chat__tail-char")];
    expect(answer.textContent).toBe(text);
    expect(faded.map((el) => el.textContent).join("")).toBe("world ");
    const opacities = faded.map((el) => Number(el.style.opacity));
    expect(opacities).toEqual([...opacities].sort((a, b) => a - b).reverse());
    expect(opacities.at(-1)).toBeCloseTo(0.05);
    expect(opacities[0]).toBeGreaterThan(0.5);
    expect(answer.querySelectorAll("code .attest-chat__tail-char")).toHaveLength(0);
    expect(answer.querySelector("button")?.children).toHaveLength(0);
    expect(answer.querySelector("[data-attest-verbatim]")?.children).toHaveLength(0);
    expect(answer.querySelector(".attest-chat__answer-artifact-slot")?.children).toHaveLength(0);

    const settled = fadedAnswer();
    applyTailFade(settled, { tail: 6, offset: 6 });
    expect(settled.querySelectorAll(".attest-chat__tail-char")).toHaveLength(0);
  });

  it("reveals 80 characters per second, settles the tail past the text and leaves no timer", () => {
    const reveal = new AnswerReveal({ reducedMotion: () => false });
    const phrase = (count: number) => Array(count).fill("abcd").join(" ");
    const full = phrase(40);

    expect(reveal.view(streaming(phrase(20)), 0)?.text).toBe(phrase(20));
    expect(reveal.view(streaming(full), 0)?.text).toBe(full.slice(0, 95));
    expect(reveal.view(streaming(full), 1000)).toEqual({ text: full.slice(0, 175), fadeOffset: 0 });
    expect(reveal.pending()).toBe(true);

    expect(reveal.view(streaming(full), 2000)).toEqual({ text: full, fadeOffset: TAIL_CHARS });
    expect(reveal.pending()).toBe(false);
    expect(pendingTimerCount()).toBe(0);
  });

  it("shows the whole text under reduced motion and once the answer is final", () => {
    const content = "abcd ".repeat(40).trim();
    const calm = new AnswerReveal({ reducedMotion: () => true });
    expect(calm.view(streaming(content), 0)).toBeUndefined();
    expect(calm.pending()).toBe(false);

    const reveal = new AnswerReveal({ reducedMotion: () => false });
    reveal.view(streaming(content), 0);
    expect(reveal.pending()).toBe(true);
    const done = streaming(content, { answer: {} as never });
    expect(reveal.view(done, 10)).toBeUndefined();
    expect(reveal.pending()).toBe(false);
  });
});
