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
});
