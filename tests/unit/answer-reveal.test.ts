import { describe, expect, it } from "vitest";

import { nextRevealFront, revealBoundary, tailOpacity, TAIL_CHARS } from "@core/chat/answerReveal";

describe("answer reveal pacing", () => {
  it("moves the front at the base speed, drains a large backlog within the lag cap and stops past the tail", () => {
    expect(nextRevealFront(0, 100, 500)).toBeCloseTo(40);
    expect(nextRevealFront(0, 2000, 1500)).toBeCloseTo(2000);
    expect(nextRevealFront(90, 100, 1000)).toBe(100 + TAIL_CHARS);
    expect(nextRevealFront(10, 100, -50)).toBe(10);
  });

  it("cuts at a word end within reach, outside an open link or bracket and between surrogate halves", () => {
    expect(revealBoundary("one two three", 9)).toBe(8);
    expect(revealBoundary("one two ", 4)).toBe(4);
    expect(revealBoundary("one two", 99)).toBe(7);
    expect(revealBoundary("see [the docs](https://example.com/page) now", 24)).toBe(4);
    expect(revealBoundary("see [the docs](https://example.com/page) now", 41)).toBe(41);
    expect(revealBoundary("see [chunk-1] now", 8)).toBe(4);
    expect(revealBoundary("see [chunk-1] now", 14)).toBe(14);
    expect(revealBoundary("[chunk-1] now", 8)).toBe(0);
    expect(revealBoundary("a [stray bracket\nnext line", 22)).toBe(22);
    expect(revealBoundary("x".repeat(100), 50)).toBe(50);
    expect(revealBoundary(`ab ${"x".repeat(40)}`, 27)).toBe(3);
    expect(revealBoundary(`ab ${"x".repeat(40)}`, 28)).toBe(28);
    expect(revealBoundary("😀".repeat(40), 31)).toBe(30);
    expect(revealBoundary("😀😀", 1)).toBe(0);
    expect(revealBoundary("ab😀", 3)).toBe(2);
  });

  it("ramps the opacity from nearly clear at the newest character to opaque at the tail length", () => {
    const ramp = [0, 4, 8, 12, TAIL_CHARS].map((distance) => tailOpacity(distance, TAIL_CHARS));

    expect(ramp[0]).toBeCloseTo(0.05);
    expect(ramp.at(-1)).toBe(1);
    expect(ramp).toEqual([...ramp].sort((a, b) => a - b));
    expect(tailOpacity(TAIL_CHARS * 3, TAIL_CHARS)).toBe(1);
    expect(tailOpacity(4, TAIL_CHARS)).toBeCloseTo(0.198, 3);
  });
});
