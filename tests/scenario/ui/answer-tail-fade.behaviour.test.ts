// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";

import { AnswerReveal } from "@apps/obsidian/ui/chat/AnswerReveal";
import { applyTailFade } from "@apps/obsidian/ui/chat/tailFade";
import { tailOpacity, TAIL_CHARS } from "@core/chat/answerReveal";
import type { ChatDisplayMessage } from "@core/conversation";
import { createContainer, resetDom } from "../../support/domHarness";

afterEach(resetDom);

function streaming(content: string, extra: Partial<ChatDisplayMessage> = {}): ChatDisplayMessage {
  return {
    id: "answer-1",
    role: "assistant",
    content,
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

function answerOf(html: string): HTMLElement {
  const answer = createContainer().createEl("div");
  answer.innerHTML = html;
  return answer;
}

function fadedChars(answer: HTMLElement): HTMLElement[] {
  return [...answer.querySelectorAll<HTMLElement>(".attest-chat__tail-char")];
}

function opacityAt(distance: number, tail: number): number {
  return Number(tailOpacity(distance, tail).toFixed(2));
}

describe("answer tail fade", () => {
  it("dims the newest prose by its distance from the end, counting code, anchors, cards and verbatim text without wrapping them", () => {
    const answer = answerOf(
      '<div class="attest-research-card">card</div>Hello <strong>wor</strong>ld <code>xy</code>' +
        '<button class="attest-chat__citation-anchor">1</button><span data-attest-verbatim>raw</span>' +
        '<div class="attest-chat__answer-artifact-slot">chart</div> end',
    );
    const text = answer.textContent;

    applyTailFade(answer, { tail: 30, offset: 0 });

    const faded = fadedChars(answer);
    const distances = [...Array.from({ length: 12 }, (_, index) => 26 - index), 3, 2, 1, 0];
    expect(answer.textContent).toBe(text);
    expect(faded.map((el) => el.textContent).join("")).toBe("Hello world  end");
    expect(faded.map((el) => Number(el.style.opacity))).toEqual(
      distances.map((distance) => opacityAt(distance, 30)),
    );
    for (const selector of [
      "code",
      "button",
      "[data-attest-verbatim]",
      ".attest-chat__answer-artifact-slot",
      ".attest-research-card",
    ]) {
      expect(answer.querySelector(selector)?.children).toHaveLength(0);
    }

    const partial = answerOf("abcdef");
    applyTailFade(partial, { tail: 6, offset: 2.5 });
    expect(
      fadedChars(partial)
        .map((el) => el.textContent)
        .join(""),
    ).toBe("cdef");
    expect(fadedChars(partial).map((el) => Number(el.style.opacity))).toEqual(
      [5.5, 4.5, 3.5, 2.5].map((distance) => opacityAt(distance, 6)),
    );

    const emoji = answerOf("a😀😀");
    applyTailFade(emoji, { tail: 2, offset: 0 });
    expect(fadedChars(emoji).map((el) => el.textContent)).toEqual(["😀", "😀"]);

    const settled = answerOf("abcdef");
    applyTailFade(settled, { tail: 6, offset: 6 });
    expect(fadedChars(settled)).toHaveLength(0);
  });

  it("reveals 80 characters per second and settles the tail past the text", () => {
    const reveal = new AnswerReveal({ reducedMotion: () => false });
    const phrase = (count: number) => Array(count).fill("abcd").join(" ");
    const full = phrase(40);

    expect(reveal.view(streaming(phrase(20)), 0)?.text).toBe(phrase(20));
    expect(reveal.view(streaming(full), 0)?.text).toBe(full.slice(0, 95));
    expect(reveal.view(streaming(full), 1000)).toEqual({ text: full.slice(0, 175), fadeOffset: 0 });
    expect(reveal.pending()).toBe(true);

    expect(reveal.view(streaming(full), 2000)).toEqual({ text: full, fadeOffset: TAIL_CHARS });
    expect(reveal.pending()).toBe(false);

    const next = streaming(phrase(60), { id: "answer-2" });
    expect(reveal.view(next, 2000)?.text).toBe(phrase(60));
  });

  it("shows the whole text under reduced motion, after a clear and once the answer is final", () => {
    const content = "abcd ".repeat(40).trim();
    const calm = new AnswerReveal({ reducedMotion: () => true });
    expect(calm.view(streaming(content), 0)).toBeUndefined();
    expect(calm.pending()).toBe(false);

    const reveal = new AnswerReveal({ reducedMotion: () => false });
    reveal.view(streaming("abcd abcd"), 0);
    expect(reveal.view(streaming(content), 0)?.text).toHaveLength(5);
    reveal.clear();
    expect(reveal.pending()).toBe(false);
    expect(reveal.view(streaming(content), 0)?.text).toBe(content);
    expect(reveal.pending()).toBe(true);

    const done = streaming(content, { answer: {} as never });
    expect(reveal.view(done, 10)?.text).toBe(content);
    expect(reveal.draining()).toBe(true);
    expect(reveal.settleDrain()).toBe(false);
    expect(reveal.view(done, 500)).toEqual({ text: content, fadeOffset: TAIL_CHARS });
    expect(reveal.draining()).toBe(false);
    expect(reveal.settleDrain()).toBe(true);
    expect(reveal.view(done, 600)).toBeUndefined();
    expect(reveal.pending()).toBe(false);
  });

  it("drains an unfinished reveal faster when the run ends and clears at once when nothing is left", () => {
    const reveal = new AnswerReveal({ reducedMotion: () => false });
    const content = "abcd ".repeat(400).trim();
    reveal.view(streaming("abcd"), 0);
    expect(reveal.view(streaming(content), 0)?.text.length).toBeLessThan(content.length);

    reveal.beginDrain();
    const early = reveal.view(streaming(content), 100)!;
    expect(early.text.length).toBeGreaterThan(80);
    expect(reveal.view(streaming(content), 400)?.fadeOffset).toBe(TAIL_CHARS);

    reveal.beginDrain();
    expect(reveal.draining()).toBe(false);
    expect(reveal.pending()).toBe(false);
  });
});
