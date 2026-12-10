// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import type { ChatDisplayMessage } from "@core/conversation";
import type { JournalEntry } from "@core/diagnosticsJournal";
import { CHAT_REPORT_FAILURE } from "@apps/obsidian/ui/diagnostics/chatModal";
import { DiagnosticReportModalController } from "@apps/obsidian/ui/diagnostics/modal";
import { buildChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/build";
import {
  renderChatHtmlDocument,
  renderChatReport,
} from "@apps/obsidian/ui/diagnostics/view/chat/render";
import { App } from "../../support/obsidian";
import {
  answeredAt,
  askedAt,
  changedAt,
  chatReportOf,
  finishedRun,
} from "../../support/chatReport";
import { isoAt, RECORDED_SETTINGS } from "../../support/diagnosticReport";
import { createContainer, installObsidianDomHelpers, resetDom } from "../../support/domHarness";

const HOSTILE = '<script>alert("x")</script>';
const SECRET = "sk-test-1234567890abcdefghij";
const usage = (inputTokens: number, outputTokens: number) => ({
  inputTokens,
  outputTokens,
  requests: 1,
  limitedRequests: 0,
});

function draw(report: ReturnType<typeof chatReportOf>): HTMLElement {
  const container = createContainer();
  renderChatReport(container, report);
  return container;
}

function turnDetails(container: HTMLElement): HTMLDetailsElement[] {
  return Array.from(container.querySelectorAll<HTMLDetailsElement>("details.dr-turn"));
}

function openTurn(details: HTMLDetailsElement): void {
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
}

function texts(container: HTMLElement, selector: string): string[] {
  return Array.from(container.querySelectorAll(selector), (node) => node.textContent ?? "");
}

describe("chat diagnostic report window", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("shows the totals of the chat as tiles without a settings-changes tile and hides zero-value tiles", () => {
    const marker: ChatDisplayMessage = {
      role: "assistant",
      kind: "compact-summary",
      content: "Summary",
      createdAt: isoAt(4),
    };
    const container = draw(
      chatReportOf(
        [
          askedAt(0),
          answeredAt(1, finishedRun({ durationMs: 1500 }, { usage: usage(10, 2) })),
          askedAt(2),
          answeredAt(3, finishedRun({ status: "failed", durationMs: 500 }, { usage: usage(5, 1) })),
          answeredAt(3.5, undefined, { compacted: true }),
          marker,
          askedAt(5),
          answeredAt(6, finishedRun({}, { usage: { ...usage(0, 0), limitedRequests: 1 } })),
        ],
        [changedAt(1, "thinkingLevel", "light", "deep")],
      ),
    );

    const tiles = texts(container, ".dr-chat-tiles .dr-metric");
    expect(tiles).toEqual([
      "Turns33 with diagnostics",
      "Duration3.0 s",
      "Tokens in / out15 / 3",
      "Errors1",
      "Warnings1",
      "Compactions1",
    ]);
    expect(container.textContent).not.toContain("Settings changes");
    expect(container.querySelector(".dr-row-compaction")?.textContent).toContain(
      "History compacted · 1 message summarised · from the saved marker",
    );
    expect(texts(container, ".dr-turn-facts .dr-badge")).toEqual([
      "instant",
      "ok",
      "instant",
      "failed",
      "1 error",
      "instant",
      "1 warning",
    ]);
    const quiet = draw(chatReportOf([askedAt(0), answeredAt(1, finishedRun({ durationMs: 0 }))]));
    expect(texts(quiet, ".dr-chat-tiles .dr-metric")).toEqual(["Turns11 with diagnostics"]);
  });

  it("draws baseline, settings, compaction and turn rows in time order and names the status of a failed turn", () => {
    const journal: JournalEntry[] = [
      { kind: "baseline", at: isoAt(0), values: { chatModelProfileId: "model-1" } },
      changedAt(3, "thinkingLevel", "light", "deep"),
      { kind: "history.compacted", at: isoAt(5), compactedCount: 4, automatic: true },
    ];
    const report = chatReportOf(
      [
        askedAt(1),
        answeredAt(2, finishedRun()),
        askedAt(4),
        answeredAt(5.5, finishedRun({ status: "failed" })),
      ],
      journal,
    );
    report.repeated = [
      { code: "a", title: "Slow output", severity: "warning", turns: [3] },
      { code: "b", title: "Broken tool", severity: "error", turns: [1, 2, 4] },
    ];
    const container = draw(report);

    expect(texts(container, ".dr-repeat")).toEqual([
      "warningSlow outputTurn 3",
      "errorBroken toolTurns 1–2, 4",
    ]);
    const rows = Array.from(container.querySelectorAll(".dr-stream > *"));
    expect(rows.map((row) => row.className)).toEqual([
      "dr-row dr-row-settings",
      "dr-turn dr-turn-completed",
      "dr-row dr-row-settings",
      "dr-turn dr-turn-failed dr-turn-bad",
      "dr-row dr-row-compaction",
    ]);
    expect(rows[0].textContent).toContain("Settings at start of recording");
    expect(rows[0].textContent).toContain("Model");
    expect(rows[2].textContent).toContain("You changed");
    expect(rows[2].textContent).toContain("Thinking level: light → deep");
    expect(rows[3].textContent).toContain("failed");
    expect(rows[4].textContent).toContain("History compacted · 4 messages summarised");
    expect(container.textContent).toContain("Settings are recorded from 2026-01-01 00:00:00 UTC");
  });

  it("builds the flow of a turn when it is opened and keeps ids and links out of the document", () => {
    const container = draw(
      chatReportOf([
        askedAt(0),
        answeredAt(1, finishedRun({ status: "failed" }, { settings: RECORDED_SETTINGS })),
        askedAt(2),
        answeredAt(3, finishedRun({ status: "failed" }, { settings: RECORDED_SETTINGS })),
      ]),
    );
    const [first, second] = turnDetails(container);

    expect(first.children).toHaveLength(1);
    expect(first.textContent).not.toContain("Settings of this run");
    openTurn(first);
    openTurn(second);

    expect(first.textContent).toContain("Settings of this run");
    expect(second.textContent).toContain("Settings of this run");
    expect(first.textContent).toContain("Ran with Run mode: deep-research");
    expect(container.querySelectorAll("[id], [aria-controls], a")).toHaveLength(0);
    expect(container.querySelectorAll("details.dr-card").length).toBeGreaterThan(2);
  });

  it("explains an empty chat and a chat whose turns saved no diagnostics", () => {
    const empty = draw(chatReportOf([]));

    expect(empty.textContent).toContain("This chat has no messages.");
    expect(empty.querySelector(".dr-stream")).toBeNull();

    const bare = draw(
      chatReportOf([
        askedAt(0),
        answeredAt(1),
        askedAt(2),
        answeredAt(3),
        askedAt(4),
        answeredAt(5),
      ]),
    );
    expect(bare.textContent).toContain("Turns 1–3 have no diagnostics saved");
    expect(bare.textContent).toContain("Settings history is not recorded for this chat");
    expect(bare.querySelectorAll(".dr-turn-bare")).toHaveLength(3);
    expect(bare.querySelector("details")).toBeNull();
    expect(texts(bare, ".dr-turn-bare")[0]).toContain("No diagnostics saved");
  });

  it("draws one fixed text when the report cannot be built or drawn or a flow cannot be drawn, and never the error", () => {
    const messages: ChatDisplayMessage[] = [askedAt(0), answeredAt(1, finishedRun())];
    const failing = [
      () => {
        throw new Error(`failure with ${SECRET}`);
      },
      () => "Chat",
    ];
    const unreadable = changedAt(1, "searchMode", "a", "b");
    Object.assign(unreadable, { field: Symbol(SECRET) });
    for (const [index, title] of failing.entries()) {
      const controller = new DiagnosticReportModalController(
        new App() as never,
        createTranslator("en").t,
      );
      controller.openChat({
        title,
        messages: () => messages,
        journal: () => ({ entries: index === 0 ? [] : [unreadable], omitted: 0 }),
        running: () => false,
      });

      expect(document.querySelector(".attest-chat__diagnostic-readable")?.textContent).toBe(
        CHAT_REPORT_FAILURE,
      );
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
      expect(
        buttons
          .filter(
            (button) =>
              button.title === "Download readable HTML" || button.title === "Refresh report",
          )
          .map((button) => button.disabled),
      ).toEqual([true, true]);
      buttons.find((button) => button.textContent === "Raw")?.click();
      expect(document.querySelector("pre")?.textContent).toBe(
        JSON.stringify({ error: CHAT_REPORT_FAILURE }, null, 2),
      );
      expect(document.body.textContent).not.toContain(SECRET);
      controller.close();
    }

    const drawing = new DiagnosticReportModalController(
      new App() as never,
      createTranslator("en").t,
    );
    drawing.openChat({
      title: () => "Chat",
      messages: () => messages,
      journal: () => undefined,
      running: () => false,
    });
    const panel = document.querySelector<HTMLElement>(".attest-chat__diagnostic-readable")!;
    panel.createDiv = () => {
      panel.createEl("p", { text: "half drawn" });
      throw new Error(`draw failure with ${SECRET}`);
    };
    document.querySelector<HTMLButtonElement>('button[title="Refresh report"]')!.click();

    expect(panel.textContent).toBe(CHAT_REPORT_FAILURE);
    drawing.close();

    const report = chatReportOf([
      askedAt(0),
      answeredAt(1, finishedRun()),
      askedAt(2),
      answeredAt(3, finishedRun({}, { settings: RECORDED_SETTINGS })),
    ]);
    const hostile = (report.stream.filter((item) => item.kind === "turn")[0] as { flows: object[] })
      .flows[0];
    Object.defineProperty(hostile, "stats", {
      get() {
        throw new Error(`flow failure with ${SECRET}`);
      },
    });
    const container = draw(report);
    const [broken, fine] = turnDetails(container);
    openTurn(broken);
    openTurn(fine);

    expect(broken.textContent).toContain("This part could not be drawn.");
    expect(fine.textContent).not.toContain("This part could not be drawn.");
    expect(fine.textContent).toContain("Ran with");
    expect(container.textContent).not.toContain(SECRET);
    const html = renderChatHtmlDocument(report);
    expect(html).toContain("This part could not be drawn.");
    expect(html).toContain("Ran with");
    expect(html).not.toContain(SECRET);
  });

  it("keeps hostile question, setting and flow text as text in the window and escaped in the document", () => {
    const flowDiagnostics = finishedRun(
      { status: "failed" },
      {
        question: HOSTILE,
        warnings: [HOSTILE],
        settings: { ...RECORDED_SETTINGS, indexProfileId: HOSTILE },
      },
    );
    const report = buildChatDiagnosticReport({
      title: HOSTILE,
      messages: [askedAt(0, HOSTILE), answeredAt(1, flowDiagnostics)],
      journal: {
        entries: [
          { kind: "baseline", at: "<b>garbage", values: { chatModelProfileId: HOSTILE } },
          { ...changedAt(1, "searchMode", HOSTILE, HOSTILE), at: "<i>junk" },
        ],
        omitted: 0,
      },
      running: false,
    });
    const container = createContainer();

    renderChatReport(container, report);
    openTurn(turnDetails(container)[0]);

    expect(container.querySelector("script, style")).toBeNull();
    expect(container.querySelector(".dr-question")?.textContent).toBe(HOSTILE);
    expect(container.querySelector(".dr-turn-question")?.textContent).toBe(HOSTILE);
    expect(container.querySelector(".dr-row-settings")?.textContent).toContain(HOSTILE);
    expect(container.querySelector(".dr-ran-with")?.textContent).toContain(HOSTILE);
    expect(container.querySelector(".dr-turn")?.textContent).toContain(HOSTILE);
    expect(texts(container, ".dr-row-head .dr-mono")).toEqual(["<b>garbage", "<i>junk"]);
    expect(container.textContent).toContain("Settings are recorded from <b>garbage");
    expect(container.querySelector("b, i")).toBeNull();
    const html = renderChatHtmlDocument(report);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html.match(/&lt;script&gt;/g)!.length).toBeGreaterThan(5);
  });

  it("builds Raw on demand, refreshes with a new message and closes the previous window on openChat", () => {
    const messages: ChatDisplayMessage[] = [
      askedAt(0, "First question"),
      answeredAt(1, finishedRun()),
    ];
    const source = {
      title: () => "Chat",
      messages: () => messages,
      journal: () => undefined,
      running: () => false,
    };
    const controller = new DiagnosticReportModalController(
      new App() as never,
      createTranslator("en").t,
    );
    controller.openChat(source);
    const button = (label: string) =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (candidate) => candidate.textContent === label || candidate.title === label,
      )!;
    const raw = document.querySelector("pre")!;
    const readable = document.querySelector<HTMLElement>(".attest-chat__diagnostic-readable")!;

    expect(raw.textContent).toBe("");
    button("Raw").click();
    expect(JSON.parse(raw.textContent ?? "").title).toBe("Chat");
    button("Readable").click();
    const empty = readable.empty.bind(readable);
    readable.empty = () => {
      empty();
      readable.scrollTop = 0;
    };
    readable.scrollTop = 120;
    messages.push(askedAt(2, "Second question"), answeredAt(3, finishedRun()));
    expect(document.body.textContent).not.toContain("Second question");
    button("Refresh report").click();

    expect(document.body.textContent).toContain("Second question");
    expect(document.querySelector(".dr-chat-tiles")?.textContent).toContain("Turns2");
    expect(readable.scrollTop).toBe(120);
    button("Raw").click();
    expect(raw.textContent).toContain("Second question");
    messages.push(askedAt(4, "Third question"));
    button("Refresh report").click();
    expect(raw.textContent).toContain("Third question");
    expect(raw.hidden).toBe(false);
    button("Readable").click();
    controller.openChat(source);
    expect(document.querySelectorAll(".attest-chat__diagnostic-readable")).toHaveLength(1);
    controller.close();
    expect(document.querySelector(".attest-chat__diagnostic-readable")).toBeNull();
  });
});
