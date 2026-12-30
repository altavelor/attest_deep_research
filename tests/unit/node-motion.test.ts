import { afterEach, describe, expect, it, vi } from "vitest";

import { createNodeMotion, NODE_ENTER_MS } from "@apps/obsidian/ui/chat/workflow/nodeMotion";
import { WorkflowUiStore } from "@apps/obsidian/ui/chat/workflow/WorkflowUiStore";

afterEach(() => vi.restoreAllMocks());

describe("node motion", () => {
  it("records what the first live render shows, then lets later parts enter for a window", () => {
    const store = new WorkflowUiStore();
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    expect(createNodeMotion(store, "run", "streaming").entrance("a")).toBeNull();

    clock.mockReturnValue(1500);
    const live = createNodeMotion(store, "run", "streaming");
    expect(live.entrance("a")).toBeNull();
    expect(live.entrance("b")).toEqual({ elapsedMs: 0 });

    clock.mockReturnValue(1900);
    expect(createNodeMotion(store, "run", "streaming").entrance("b")).toEqual({ elapsedMs: 400 });
    clock.mockReturnValue(1500 + NODE_ENTER_MS - 1);
    expect(live.entrance("b")).not.toBeNull();
    clock.mockReturnValue(1500 + NODE_ENTER_MS);
    expect(live.entrance("b")).toBeNull();
  });

  it("animates a finished run only for parts that appear after it was watched live", () => {
    const store = new WorkflowUiStore();
    expect(createNodeMotion(store, "history", "complete").entrance("a")).toBeNull();
    expect(createNodeMotion(undefined, "run", "streaming").entrance("a")).toBeNull();

    createNodeMotion(store, "run", "streaming").entrance("a");
    expect(createNodeMotion(store, "run", "complete").entrance("run-summary")).toEqual({
      elapsedMs: 0,
    });
    store.clear();
    expect(createNodeMotion(store, "run", "complete").entrance("run-summary")).toBeNull();
  });
});
