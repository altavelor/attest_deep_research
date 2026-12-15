// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { renderResearchCard } from "@apps/obsidian/ui/chat/deep-research/researchPlanCard";
import type { ResearchCardContext } from "@apps/obsidian/ui/chat/deep-research/researchCardContext";
import type { ResearchHistoryEntry } from "@core/research/deepResearch";
import { installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { finishedReport } from "../../support/deepResearch";
import { planReviewControls } from "../../support/researchCards";
import { ResearchExportController } from "@apps/obsidian/ui/chat/deep-research/researchExportController";

const t = createTranslator("en").t;

beforeEach(() => installObsidianDomHelpers());
afterEach(() => resetDom());

function card(phase: ResearchHistoryEntry["phase"], context: Partial<ResearchCardContext> = {}) {
  const { markdown: _markdown, ...summary } = finishedReport("Tides follow the moon.");
  const entry: ResearchHistoryEntry = {
    researchId: "research-1",
    question: "Why are there tides?",
    phase,
    terminalReason: null,
    createdAt: summary.createdAt,
    updatedAt: summary.createdAt,
    report: summary,
  };
  const host = document.createElement("div");
  renderResearchCard(
    host,
    { researchId: "research-1", artifact: "plan", revision: 1 },
    {
      view: { status: "ready", active: null, history: [entry] },
      t,
      sentTurns: new Set(),
      ...planReviewControls(),
      onTurn: () => {},
      ...context,
    },
  );
  return host.querySelector<HTMLButtonElement>(".attest-research-report__rewrite");
}

describe("regenerating the report from the finished research card", () => {
  it("sends a rewrite turn with the instruction the user gave, or without one", () => {
    const onTurn = vi.fn();
    const onRewriteReport = vi.fn();
    const button = card("completed", { onTurn, onRewriteReport })!;

    expect(button.textContent).toBe("Rewrite text…");
    button.click();
    const [request] = onRewriteReport.mock.calls[0]!;
    request.send("Add a chart");
    request.send(null);

    expect(onRewriteReport).toHaveBeenCalledWith(
      expect.objectContaining({ researchId: "research-1" }),
    );
    expect(onTurn.mock.calls).toEqual([
      [
        { type: "rewrite", researchId: "research-1", instruction: "Add a chart" },
        "Rewrite the report text: Add a chart",
      ],
      [{ type: "rewrite", researchId: "research-1", instruction: null }, "Rewrite the report text"],
    ]);
  });

  it("sits on the export row beside the export button", () => {
    const exports = new ResearchExportController({
      exportReport: async () => ({ path: "Attest/Research/report.md" }),
      defaultFolder: () => "Attest/Research",
      requestRedisplay: () => {},
    });
    const rewrite = card("completed", { exports, onRewriteReport: vi.fn() })!;
    const row = rewrite.parentElement!;

    expect(row.classList.contains("attest-research-report__export")).toBe(true);
    expect([...row.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Rewrite text…",
      "Export to note",
      "Attest/Research",
    ]);
  });

  it("is disabled while a turn runs and absent without a handler or a completed report", () => {
    const onRewriteReport = vi.fn();

    expect(card("completed", { onRewriteReport, running: true })!.disabled).toBe(true);
    expect(card("completed")).toBeNull();
    expect(card("cancelled", { onRewriteReport })).toBeNull();
  });
});
