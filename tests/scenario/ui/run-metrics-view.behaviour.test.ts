// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { createIdleSessionState } from "@application/use-cases/chat/chatSessionSnapshots";
import { RunStatusController } from "@apps/obsidian/ui/chat/RunStatusController";
import { createRunStatusLine } from "@apps/obsidian/ui/chat/RunStatusLine";
import { emptyBudgetState } from "@core/research/deepResearch";
import { estimateTextTokensFromLength } from "@core/research/prompts";
import { pendingResearch } from "../../support/deepResearch";
import {
  advanceTime,
  createContainer,
  pendingTimerCount,
  resetDom,
  restoreDomTimers,
  useDomFakeTimers,
} from "../../support/domHarness";

function harness() {
  let line = createRunStatusLine(createContainer());
  const session = createIdleSessionState("chat", { chatModelProfileId: "", searchMode: "none" });
  const controller = new RunStatusController({
    session: () => session,
    t: createTranslator("en").t,
    locale: () => "en",
    getContextWindowUsage: () => null,
    getLine: () => line,
    registerInterval: (id) => id,
  });
  const swapLine = () => {
    const previous = line;
    line = createRunStatusLine(createContainer());
    return previous;
  };
  const item = (key: string) =>
    line.metricsEl.querySelector<HTMLElement>(`[data-metric="${key}"]`)!;
  const valueOf = (key: string) =>
    item(key).querySelector(".attest-chat__metric-value")!.textContent;
  return { session, controller, line: () => line, swapLine, item, valueOf };
}

beforeEach(useDomFakeTimers);
afterEach(() => {
  vi.restoreAllMocks();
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
    expect(item("speed").hidden).toBe(true);
    expect(item("steps").hidden).toBe(true);
    expect(valueOf("cache")).toBe("97%");

    session.runMetrics = { ...session.runMetrics, inputTokens: 999_999 };
    controller.refresh();
    await advanceTime(3000);
    expect(valueOf("in")).toBe("999,999");

    session.runMetrics = { ...session.runMetrics, inputTokens: 1_000_000 };
    controller.refresh();
    await advanceTime(3000);
    expect(valueOf("in")).toBe("1M");
    expect(pendingTimerCount()).toBe(0);
  });

  it("shows the live and committed Deep Research round budget in the status line", () => {
    const { session, controller, item, valueOf } = harness();
    const research = pendingResearch();
    const initial = emptyBudgetState();
    const budget = { ...initial, consumed: { ...initial.consumed, modelRounds: 4 } };
    session.deepResearch = {
      status: "ready",
      section: { schema: 1, active: { ...research, budget }, history: [] },
    };
    session.messages.push({
      role: "user",
      content: "Research this",
      createdAt: "2026-01-01T00:00:00.000Z",
      researchTurn: true,
    });
    session.status = "running";
    session.researchActivity = {
      researchId: research.researchId,
      at: 1000,
      stage: "writing",
      stages: {},
      step: { kind: "writing", words: 0, headings: [] },
      budget: { activeMs: 1000, modelRounds: 7, branchAttempts: 2 },
    };
    controller.refresh();
    expect(item("steps").hidden).toBe(false);
    expect(valueOf("steps")).toBe("7 / 280");

    session.status = "interrupted";
    session.researchActivity = null;
    controller.refresh();
    expect(valueOf("steps")).toBe("4 / 280");

    session.messages.push({
      role: "user",
      content: "Another question",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    controller.refresh();
    expect(item("steps").hidden).toBe(true);
    controller.dispose();
  });

  it("marks steps as warning and critical near the round limit, hides them after a fallback, and shows a zero cache rate once totals exist", () => {
    const { session, controller, item, valueOf } = harness();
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
    expect(item("steps").hidden).toBe(true);
    expect(valueOf("cache")).toBe("0%");

    session.status = "running";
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

  it("keeps the output count across a rerendered status line and restarts it for the next run", async () => {
    const { session, controller, valueOf, item, line, swapLine } = harness();
    session.status = "running";
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    controller.refresh();
    expect([valueOf("in"), valueOf("out"), valueOf("speed")]).toEqual(["0", "0", "0/s"]);
    expect(item("cache").hidden).toBe(true);

    const streamed = 400;
    session.messages[0]!.content = "x".repeat(streamed);
    controller.refresh();
    await advanceTime(2000);
    const estimate = String(estimateTextTokensFromLength(streamed));
    expect(valueOf("out")).toBe(estimate);

    const previous = swapLine();
    controller.refresh();
    expect(previous.metricsEl.querySelector("[data-metric]")).toBeNull();
    expect(line().metricsEl.querySelectorAll("[data-metric]")).toHaveLength(5);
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

    session.status = "completed";
    controller.refresh();
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    session.runMetrics = null;
    session.status = "running";
    controller.refresh();
    expect([valueOf("in"), valueOf("out")]).toEqual(["0", "0"]);
    session.messages[1]!.content = "y".repeat(80);
    controller.refresh();
    await advanceTime(2000);
    expect(valueOf("out")).toBe(String(estimateTextTokensFromLength(80)));

    controller.resetForChat();
    expect([valueOf("in"), valueOf("out")]).toEqual(["0", "0"]);

    controller.dispose();
    expect(line().metricsEl.querySelectorAll("[data-metric]")).toHaveLength(0);
    expect(pendingTimerCount()).toBe(0);
  });

  it("keeps the streamed output estimate when a run stops before its final usage and ends on the exact value when it completes", async () => {
    const { session, controller, valueOf } = harness();
    session.status = "running";
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    controller.refresh();
    session.messages[0]!.content = "x".repeat(400);
    controller.refresh();
    await advanceTime(2000);
    const estimate = String(estimateTextTokensFromLength(400));
    expect(valueOf("out")).toBe(estimate);

    session.runMetrics = { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, requests: 1 };
    session.status = "interrupted";
    controller.refresh();
    await advanceTime(2000);
    expect(valueOf("out")).toBe(estimate);

    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    session.runMetrics = null;
    session.status = "running";
    controller.refresh();
    session.messages[1]!.content = "y".repeat(400);
    controller.refresh();
    await advanceTime(2000);
    expect(valueOf("out")).toBe(estimate);

    session.messages[1]!.usage = { inputTokens: 10, outputTokens: 3 };
    session.status = "completed";
    controller.refresh();
    await advanceTime(2000);
    expect(valueOf("out")).toBe("3");
  });

  it("eases the output speed toward a steady rate instead of jumping to it", async () => {
    const { session, controller, valueOf } = harness();
    session.status = "running";
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    controller.refresh();
    const readings: number[] = [];
    for (let step = 0; step < 40; step += 1) {
      session.runMetrics = {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        requests: 0,
        streamedOutputChars: 40 * (step + 1),
      };
      controller.refresh();
      await advanceTime(100);
      readings.push(Number.parseInt(valueOf("speed").replace(/\D/g, ""), 10));
    }

    const steady = readings.at(-1)!;
    const firstRise = readings.find((reading) => reading > 0)!;
    expect(steady).toBeGreaterThan(0);
    expect(firstRise).toBeLessThan(steady * 0.6);
    const steps = readings.map((reading, index) => Math.abs(reading - (readings[index - 1] ?? 0)));
    expect(Math.max(...steps)).toBeLessThan(steady * 0.4);
  });

  it("averages unequal parallel session rates and drops a session after it stops streaming", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    const { session, controller, valueOf } = harness();
    session.status = "running";
    controller.refresh();

    for (let step = 1; step <= 60; step++) {
      await advanceTime(100);
      const first = 40 * step;
      const second = 16 * Math.min(step, 30);
      session.runMetrics = {
        inputTokens: 0,
        outputTokens: 1200,
        cachedInputTokens: 0,
        requests: 2,
        streamedOutputChars: first + second,
        streamedOutputCharsBySession: { 1: first, 2: second },
      };
      controller.refresh();
      if (step === 30) expect(Number.parseInt(valueOf("speed"), 10)).toBeCloseTo(70, -1);
    }

    expect(Math.abs(Number.parseInt(valueOf("speed"), 10) - 100)).toBeLessThanOrEqual(6);
    expect(valueOf("out")).toBe("1,200");
    controller.dispose();
  });

  it("returns to zero while idle even when parallel requests report large final totals", async () => {
    const { session, controller, valueOf } = harness();
    session.status = "running";
    session.messages.push({
      role: "assistant",
      content: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    controller.refresh();
    for (let step = 0; step < 30; step += 1) {
      session.runMetrics = {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        requests: 0,
        streamedOutputChars: 40 * (step + 1),
      };
      controller.refresh();
      await advanceTime(100);
    }
    await advanceTime(300);
    const streaming = Number.parseInt(valueOf("speed"), 10);
    expect(streaming).toBeGreaterThan(0);

    for (const outputTokens of [20_000, 40_000, 60_000]) {
      session.runMetrics = { ...session.runMetrics!, outputTokens };
      controller.refresh();
      await advanceTime(300);
    }
    expect(Number.parseInt(valueOf("speed"), 10)).toBeLessThanOrEqual(streaming * 1.1);

    const frames = vi.spyOn(window, "requestAnimationFrame");
    await advanceTime(6000);
    frames.mockClear();
    await advanceTime(1000);
    expect(frames).not.toHaveBeenCalled();
    controller.refresh();
    await advanceTime(2000);
    expect(valueOf("speed")).toBe("0/s");
    expect(valueOf("out")).toBe("60,000");
  });

  it("writes the totals at once when a chat opens and counts up only for later changes", async () => {
    const { session, controller, valueOf } = harness();
    const totals = (inputTokens: number) => ({
      inputTokens,
      outputTokens: 540,
      cachedInputTokens: 0,
      requests: 1,
    });
    session.status = "completed";
    session.runMetrics = totals(36200);
    controller.refresh();
    expect(valueOf("in")).toBe("36,200");
    expect(pendingTimerCount()).toBe(0);

    session.runMetrics = totals(50000);
    controller.refresh();
    expect(valueOf("in")).not.toBe("50,000");
    await advanceTime(3000);
    expect(valueOf("in")).toBe("50,000");

    controller.resetForChat();
    session.runMetrics = totals(90000);
    controller.refresh();
    expect(valueOf("in")).toBe("90,000");
    expect(pendingTimerCount()).toBe(0);
  });

  it("hides the status row in a new chat until the first question, but shows it for a notice", () => {
    const { session, controller, line } = harness();
    controller.refresh();
    expect(line().el.hidden).toBe(true);

    line().setNotice("Indexing");
    expect(line().el.hidden).toBe(false);
    line().setNotice(null);
    expect(line().el.hidden).toBe(true);

    session.messages.push({ role: "user", content: "Hi", createdAt: "2026-01-01T00:00:00.000Z" });
    controller.refresh();
    expect(line().el.hidden).toBe(false);
  });

  it("writes the numbers at once when reduced motion is requested", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    const { session, controller, valueOf } = harness();
    session.status = "completed";
    session.runMetrics = {
      inputTokens: 36200,
      outputTokens: 540,
      cachedInputTokens: 0,
      requests: 1,
    };
    controller.refresh();
    expect(valueOf("in")).toBe("36,200");
    expect(valueOf("out")).toBe("540");
  });
});
