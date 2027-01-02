// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { WEB_FETCH_TOOL } from "@core/agent";
import type { ContextWindowUsage } from "@apps/obsidian/ui/chat/contextWindowUsage";
import { RunStatusController } from "@apps/obsidian/ui/chat/RunStatusController";
import type { RunStatusLine, RunStatusView } from "@apps/obsidian/ui/chat/RunStatusLine";
import {
  advanceTime,
  createContainer,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../support/domHarness";

function createController(usage: () => ContextWindowUsage | null = () => null) {
  const session = createIdleSessionState("chat", { chatModelProfileId: "", searchMode: "none" });
  const line: RunStatusLine = {
    el: document.createElement("div"),
    metricsEl: createContainer(),
    update: vi.fn<(view: RunStatusView) => void>(),
    setNotice: vi.fn(),
    setAsked: vi.fn(),
  };
  const registerInterval = vi.fn((id: number) => id);
  const controller = new RunStatusController({
    session: () => session,
    t: createTranslator("en").t,
    locale: () => "en",
    getContextWindowUsage: usage,
    getLine: () => line,
    registerInterval,
    now: () => performance.now(),
  });
  const lastView = () => vi.mocked(line.update).mock.lastCall![0];
  return { controller, session, registerInterval, lastView };
}

beforeEach(useDomFakeTimers);
afterEach(() => {
  restoreDomTimers();
  resetDom();
});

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

    session.messages.push({
      role: "assistant",
      content: "Answer",
      createdAt: "2026-01-01T00:00:00.000Z",
      researchProgress: {
        phase: "complete",
        disclosure: "auto",
        view: "compact",
        reasoning: { phase: "complete", segments: [], durationMs: 75_000 },
        checkpoints: [],
        chain: [],
      },
    });
    session.status = "completed";
    controller.refresh();
    expect(lastView().texts).toEqual({ label: "Done", detail: "1 min 15 s" });
    expect(pendingTimerCount()).toBe(0);

    controller.resetForChat();
    controller.refresh();
    expect(lastView().texts.label).toBe("");

    session.status = "running";
    controller.refresh();
    controller.resetForChat();
    expect(pendingTimerCount()).toBe(0);
  });

  it("shows the last round fill while running and the estimate when the round has no tokens", () => {
    const usage = { estimatedTokens: 500, limitTokens: 1000 };
    const { controller, session, lastView } = createController(() => usage);
    controller.refresh();
    expect(lastView().context).toMatchObject({ percent: 50, level: "normal" });

    session.status = "running";
    session.round = { round: 1, limit: 8, lastInputTokens: 900, lastOutputTokens: 50 };
    controller.refresh();
    expect(lastView().context).toMatchObject({ percent: 95, level: "crit" });
    expect(lastView().context?.title).toContain("950");

    session.round = { round: 1, limit: 8, lastInputTokens: 0, lastOutputTokens: 0 };
    controller.refresh({ forceContext: true });
    expect(lastView().context).toMatchObject({ percent: 50 });
    expect(lastView().context?.title).toContain("500");
  });

  it("uses the live main research context rather than aggregate or stale round usage", () => {
    const { controller, session, lastView } = createController(() => ({
      estimatedTokens: 100,
      limitTokens: 1000,
    }));
    session.status = "running";
    session.round = { round: 1, limit: 8, lastInputTokens: 20, lastOutputTokens: 0 };
    session.runMetrics = {
      inputTokens: 9000,
      outputTokens: 1000,
      cachedInputTokens: 0,
      requests: 4,
      mainContextTokens: 450,
    };
    controller.refresh();
    expect(lastView().context).toMatchObject({ percent: 45 });
    expect(lastView().context?.title).toContain("450");
  });

  it("recomputes the context estimate at most once a second while running", async () => {
    const usage = vi.fn(() => ({ estimatedTokens: 500, limitTokens: 1000 }));
    const { controller, session } = createController(usage);
    session.status = "running";
    controller.refresh();
    controller.refresh();
    controller.refresh();
    expect(usage).toHaveBeenCalledTimes(1);

    await advanceTime(1000);
    expect(usage).toHaveBeenCalledTimes(2);
    controller.refresh();
    expect(usage).toHaveBeenCalledTimes(2);
    controller.refresh({ forceContext: true });
    expect(usage).toHaveBeenCalledTimes(3);
  });
});
