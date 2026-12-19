// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { RunStatusController } from "@apps/obsidian/ui/chat/RunStatusController";
import { createRunStatusLine } from "@apps/obsidian/ui/chat/RunStatusLine";
import { estimateTextTokensFromLength } from "@core/research/prompts";
import {
  advanceTime,
  createContainer,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";

function harness() {
  const container = createContainer();
  const line = createRunStatusLine(container);
  const session = createIdleSessionState("chat", { chatModelProfileId: "", searchMode: "none" });
  const controller = new RunStatusController({
    session: () => session,
    t: createTranslator("en").t,
    locale: () => "en",
    getContextWindowUsage: () => null,
    getLine: () => line,
    registerInterval: (id) => id,
  });
  const item = (key: string) =>
    line.metricsEl.querySelector<HTMLElement>(`[data-metric="${key}"]`)!;
  const valueOf = (key: string) =>
    item(key).querySelector(".attest-chat__metric-value")!.textContent;
  return { session, controller, line, item, valueOf };
}

beforeEach(useDomFakeTimers);
afterEach(() => {
  restoreDomTimers();
  resetDom();
});

describe("run metrics view", () => {
  it("shows the run totals, steps and cache as icon metrics", async () => {
    const { session, controller, item, valueOf } = harness();
    session.status = "running";
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    controller.refresh();
    session.runMetrics = {
      inputTokens: 36200,
      outputTokens: 540,
      cachedInputTokens: 35000,
      requests: 4,
    };
    session.round = { round: 4, limit: 30, lastInputTokens: 1000, lastOutputTokens: 200 };
    controller.refresh();
    await advanceTime(2000);

    expect(valueOf("in")).toBe("36,200");
    expect(valueOf("out")).toBe("540");
    expect(valueOf("steps")).toBe("4 / 30");
    expect(valueOf("cache")).toBe("97%");
    expect(valueOf("speed")).toMatch(/^\d+\/s$/);
    expect(item("steps").hidden).toBe(false);

    session.status = "completed";
    controller.refresh();
    expect(valueOf("speed")).toBe("—");

    session.runMetrics = { ...session.runMetrics, inputTokens: 999_999 };
    controller.refresh();
    await advanceTime(3000);
    expect(valueOf("in")).toBe("999,999");

    session.runMetrics = { ...session.runMetrics, inputTokens: 1_000_000 };
    controller.refresh();
    await advanceTime(3000);
    expect(valueOf("in")).toBe("1M");
  });

  it("marks steps as warning and critical near the round limit and hides them after a fallback", () => {
    const { session, controller, item } = harness();
    session.status = "completed";
    session.messages.push({
      role: "assistant",
      content: "Done",
      createdAt: "2026-01-01T00:00:00.000Z",
      usage: { inputTokens: 120, outputTokens: 7 },
    });
    controller.refresh();
    expect(item("in").hidden).toBe(false);
    expect(item("cache").hidden).toBe(true);
    expect(item("steps").hidden).toBe(true);

    session.runMetrics = { inputTokens: 100, outputTokens: 5, cachedInputTokens: 0, requests: 1 };
    session.round = { round: 24, limit: 30, lastInputTokens: 0, lastOutputTokens: 0 };
    controller.refresh();
    expect(item("steps").classList.contains("is-warn")).toBe(true);

    session.round = { round: 29, limit: 30, lastInputTokens: 0, lastOutputTokens: 0 };
    controller.refresh();
    expect(item("steps").classList.contains("is-crit")).toBe(true);
    expect(item("steps").classList.contains("is-warn")).toBe(false);

    session.messages.push({
      role: "assistant",
      content: "Fallback",
      createdAt: "2026-01-01T00:00:01.000Z",
      isFallback: true,
    });
    controller.refresh();
    expect(item("steps").hidden).toBe(true);
  });

  it("keeps the output count from decreasing during a run and removes its items on dispose", async () => {
    const { session, controller, valueOf, line } = harness();
    session.status = "running";
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    controller.refresh();

    const streamed = 400;
    session.messages[0]!.content = "x".repeat(streamed);
    controller.refresh();
    await advanceTime(2000);
    const estimate = String(estimateTextTokensFromLength(streamed));
    expect(valueOf("out")).toBe(estimate);

    session.runMetrics = { inputTokens: 10, outputTokens: 20, cachedInputTokens: 0, requests: 1 };
    controller.refresh();
    await advanceTime(2000);
    expect(valueOf("out")).toBe(estimate);

    session.runMetrics = { inputTokens: 10, outputTokens: 500, cachedInputTokens: 0, requests: 2 };
    controller.refresh();
    session.messages[0]!.content += "x".repeat(40);
    controller.refresh();
    await advanceTime(2000);
    expect(valueOf("out")).toBe(String(500 + estimateTextTokensFromLength(40)));

    controller.dispose();
    expect(line.metricsEl.querySelectorAll("[data-metric]")).toHaveLength(0);
    expect(pendingTimerCount()).toBe(0);
  });
});
