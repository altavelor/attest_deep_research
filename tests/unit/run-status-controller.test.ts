// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { WEB_FETCH_TOOL } from "@core/agent";
import { RunStatusController } from "@apps/obsidian/ui/chat/RunStatusController";
import type { RunStatusLine, RunStatusView } from "@apps/obsidian/ui/chat/RunStatusLine";
import {
  advanceTime,
  pendingTimerCount,
  restoreDomTimers,
  useDomFakeTimers,
} from "../support/domHarness";

function createController() {
  const session = createIdleSessionState("chat", { chatModelProfileId: "", searchMode: "none" });
  const line: RunStatusLine = {
    el: document.createElement("div"),
    metricsEl: document.createElement("div"),
    update: vi.fn<(view: RunStatusView) => void>(),
    setNotice: vi.fn(),
  };
  const registerInterval = vi.fn((id: number) => id);
  const controller = new RunStatusController({
    session: () => session,
    t: createTranslator("en").t,
    locale: () => "en",
    getContextWindowUsage: () => null,
    getLine: () => line,
    registerInterval,
    now: () => performance.now(),
  });
  const lastView = () => vi.mocked(line.update).mock.lastCall![0];
  return { controller, session, registerInterval, lastView };
}

beforeEach(useDomFakeTimers);
afterEach(restoreDomTimers);

describe("run status controller", () => {
  it("keeps a pending fetch visible during silence and waits once the model is idle", async () => {
    const { controller, session, lastView } = createController();
    session.status = "running";
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:00:00.000Z",
      researchProgress: {
        phase: "streaming",
        disclosure: "auto",
        view: "expanded",
        reasoning: { phase: "streaming", segments: [] },
        checkpoints: [],
        chain: [
          {
            kind: "tool-call",
            id: "fetch",
            name: WEB_FETCH_TOOL,
            label: "Read pages",
            status: "pending",
            args: { resultIds: ["one", "two"] },
          },
        ],
      },
    });
    controller.noteActivity();
    controller.refresh();
    expect(lastView().texts).toEqual({ label: "Fetching pages", detail: "2 pages" });

    await advanceTime(3000);
    expect(lastView().state.label).toBe("fetching");
    session.messages[0]!.researchProgress!.chain = [];
    controller.noteActivity();
    controller.refresh();

    await advanceTime(2000);
    expect(lastView().state.kind).toBe("running");
    await advanceTime(1000);
    expect(lastView().texts).toEqual({ label: "Waiting for model", detail: "Silent for 3 s" });
  });

  it("shows terminal states for a seen run and owns only one interval", () => {
    const { controller, session, registerInterval, lastView } = createController();
    session.status = "completed";
    controller.refresh();
    expect(lastView().state.kind).toBe("idle");

    session.status = "running";
    controller.noteActivity();
    controller.refresh();
    controller.refresh();
    expect(registerInterval).toHaveBeenCalledTimes(1);
    expect(pendingTimerCount()).toBe(1);

    session.status = "completed";
    controller.refresh();
    expect(lastView().texts.label).toBe("Done");
    expect(pendingTimerCount()).toBe(0);

    controller.resetForChat();
    controller.refresh();
    expect(lastView().texts.label).toBe("");
  });
});
