// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderStreamedAnswer } from "@apps/obsidian/ui/chat/streamedAnswer";
import { createContainer, installObsidianDomHelpers, resetDom } from "../support/domHarness";

describe("streamed answer", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("renders a settled block once, redraws only the growing tail, rebuilds after an edit and ignores a stale render", async () => {
    const render = vi.fn(async (markdown: string, target: HTMLElement) => {
      target.textContent = markdown;
    });
    const afterTail = vi.fn();
    const host = createContainer();
    const run = (markdown: string, current = true) =>
      renderStreamedAnswer(host, {
        markdown,
        render,
        decorate: vi.fn(),
        afterTail,
        isCurrent: () => current,
      });
    const shown = () => Array.from(host.children).map((child) => child.textContent);

    await run("A\n\nB");
    await run("A\n\nB more\n\nC");
    await run("A\n\nB more\n\nC text");

    expect(render.mock.calls.map(([markdown]) => markdown)).toEqual([
      "A",
      "B",
      "B more",
      "C",
      "C text",
    ]);
    expect(shown()).toEqual(["A", "B more", "C text"]);
    expect(afterTail).toHaveBeenLastCalledWith(host.lastElementChild);

    await run("X\n\nY", false);
    expect(shown()).toEqual(["A", "B more", "C text"]);

    await run("A2\n\nB more\n\nC text");
    expect(shown()).toEqual(["A2", "B more", "C text"]);
  });

  it("runs one render at a time, publishes each finished one and collapses waiting requests into the newest", async () => {
    const gates: Array<() => void> = [];
    let active = 0;
    let overlap = 0;
    const render = vi.fn(async (markdown: string, target: HTMLElement) => {
      active += 1;
      overlap = Math.max(overlap, active);
      await new Promise<void>((resolve) => gates.push(resolve));
      target.textContent = markdown;
      active -= 1;
    });
    const host = createContainer();
    const run = (markdown: string) =>
      renderStreamedAnswer(host, {
        markdown,
        render,
        decorate: vi.fn(),
        afterTail: vi.fn(),
        isCurrent: () => true,
      });
    const shown = () => Array.from(host.children).map((child) => child.textContent);
    const release = async () => {
      gates.shift()?.();
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    };

    const first = run("one");
    await run("two");
    await run("three");
    expect(render).toHaveBeenCalledTimes(1);

    await release();
    expect(shown()).toEqual(["one"]);
    expect(render.mock.calls.map(([markdown]) => markdown)).toEqual(["one", "three"]);

    await release();
    await first;
    expect(shown()).toEqual(["three"]);
    expect(overlap).toBe(1);
  });
});
