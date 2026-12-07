// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { DiagnosticReportModalController } from "@apps/obsidian/ui/diagnostics/modal";
import { App } from "../../support/obsidian";
import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import { ChatDiagnosticReport } from "@apps/obsidian/ui/diagnostics/report/chat/types";
import { RunFlow } from "@apps/obsidian/ui/diagnostics/report/types";
import { renderChatHtmlDocument } from "@apps/obsidian/ui/diagnostics/view/chat/render";
import { flowNodes } from "@apps/obsidian/ui/diagnostics/view/chat/turn";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { answeredAt, askedAt, chatReportOf, finishedRun } from "../../support/chatReport";
import { createContainer, installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import { drawFlow, flowCard } from "../../support/flowDraw";
import {
  minimalDiagnostics,
  RECORDED_SETTINGS,
  reportWithEverySection,
  researchReport,
  researchWork,
  sessionTrace,
  traceStep,
  branchTrace,
  gatherWork,
  qualityReport,
  twoBranchReport,
  wrongTypedReport,
  fullResearchReport,
} from "../../support/diagnosticReport";

const HOSTILE = '<script>alert("x")</script>';

function oneTurnChatOf(flow: RunFlow): ChatDiagnosticReport {
  const chat = chatReportOf([askedAt(0), answeredAt(1, finishedRun())]);
  return {
    ...chat,
    stream: chat.stream.map((item) => (item.kind === "turn" ? { ...item, flows: [flow] } : item)),
  };
}

function cardTitles(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll("summary.dr-card-title")).map(
    (summary) => summary.textContent,
  );
}

describe("diagnostic report window", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("shows hostile question, finding and tool argument text as plain text", () => {
    const container = createContainer();

    drawFlow(container, reportWithEverySection(HOSTILE));

    expect(container.shadowRoot).toBeNull();
    expect(container.querySelector("script, style")).toBeNull();
    expect(flowCard(container, "Attention")?.textContent).toContain(HOSTILE);
    expect(flowCard(container, "Run trace")?.textContent).toContain(
      JSON.stringify({ query: HOSTILE }),
    );
  });

  it("draws no attention card and no deep research for a report that lacks them", () => {
    const container = createContainer();

    drawFlow(
      container,
      buildRunFlow(minimalDiagnostics({ question: "Q", executionStrategy: "instant" })),
    );

    expect(flowCard(container, "Attention")).toBeNull();
    expect(flowCard(container, "Deep Research")).toBeNull();
    for (const title of ["Timeline", "Branches", "Stages"]) {
      expect(flowCard(container, title), title).toBeNull();
    }
    expect(cardTitles(container)).toEqual(["Input"]);
  });

  it("draws the timeline, the branch table and the stage table open ahead of a plan card that no longer repeats them", () => {
    const container = createContainer();

    drawFlow(container, twoBranchReport(true));

    const research = ["Timeline", "Branches", "Stages", "Quality", "Deep Research"];
    expect(cardTitles(container).filter((title) => research.includes(title ?? ""))).toEqual(
      research,
    );
    for (const title of research) {
      expect(flowCard(container, title)?.hasAttribute("open"), title).toBe(true);
    }
    const plan = flowCard(container, "Deep Research")?.textContent ?? "";
    expect(plan).toContain("Plan revision 1");
    expect(plan).not.toContain("Works");
    expect(plan).not.toContain("Tokens by stage");
    const timeline = flowCard(container, "Timeline") as HTMLElement;
    expect(timeline.querySelectorAll("td[colspan]").length).toBeGreaterThan(5);
    expect(container.querySelector("[style]")).toBeNull();
    expect(cardTitles(container)).toEqual([
      "Attention",
      "Timeline",
      "Branches",
      "Stages",
      "Quality",
      "Deep Research",
      "Input",
    ]);
    expect(flowCard(container, "Branches")?.textContent).toContain("2 more works omitted");
  });

  it("names the missing groups of a report saved before times were recorded, but not for a run that never started", () => {
    const container = createContainer();

    drawFlow(container, twoBranchReport(false));

    expect(flowCard(container, "Timeline")?.textContent).toBe(
      "TimelineNot recorded in this version: timeline",
    );
    const headers = (title: string) =>
      Array.from(flowCard(container, title)?.querySelectorAll("th") ?? []).map(
        (header) => header.textContent,
      );
    expect(flowCard(container, "Branches")?.textContent).toContain("branch times");
    expect(flowCard(container, "Stages")?.textContent).toContain("stage times");
    expect(headers("Branches")).not.toContain("Duration");
    expect(headers("Stages")).toEqual(["Stage", "Input", "Output"]);
    expect(flowCard(container, "Stages")?.textContent).not.toContain("—");

    const idle = createContainer();
    drawFlow(idle, researchReport({ works: [researchWork({ attempts: 0 })] }));
    expect(flowCard(idle, "Branches")).not.toBeNull();
    expect(flowCard(idle, "Timeline")).toBeNull();
    expect(idle.textContent).not.toContain("Not recorded");
  });

  it("draws the source funnel with a total row and highlights the low read share, the dropped and the unread sources", () => {
    const container = createContainer();
    const report = qualityReport({
      works: [
        gatherWork("b-1", [{ fetches: 2 }], {
          citationTokens: 3,
          unreadSources: 2,
          citedUnreadSources: 2,
        }),
        gatherWork("b-2", [{ fetches: 2 }], {
          citationTokens: 1,
          unreadSources: 0,
          citedUnreadSources: 0,
        }),
      ],
      traces: [
        branchTrace("b-1", { admittedEvidence: 8, droppedEvidence: 3 }),
        branchTrace("b-2", { admittedEvidence: 5, droppedEvidence: 0 }),
      ],
      quality: {
        report: {
          sourcesFound: 16,
          sourcesCited: 4,
          documentsOpened: 7,
          removedCitations: 0,
          uncitedBranches: [],
        },
        verification: null,
      },
    });

    drawFlow(container, report);

    const quality = flowCard(container, "Quality") as HTMLElement;
    expect(quality.hasAttribute("open")).toBe(true);
    const rows = Array.from(quality.querySelectorAll("tbody tr")).map((row) =>
      Array.from(row.children).map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["b-1", "11", "8", "3", "2", "33%", "3", "2"],
      ["b-2", "5", "5", "0", "2", "100%", "1", "0"],
      ["Total", "16", "13", "3", "4", "50%", "4", "2"],
    ]);
    expect(
      Array.from(quality.querySelectorAll(".dr-cell-warning")).map((cell) => cell.textContent),
    ).toEqual(["3", "33%", "2", "3", "2"]);
    expect(quality.textContent).toContain("Sources cited by the report: 4");
    expect(quality.textContent).not.toContain("erification");
  });

  it("names each quality group a report saved before this version lacks and draws no Quality card for a run without works", () => {
    const container = createContainer();

    drawFlow(container, twoBranchReport(true));

    const notes = Array.from(
      flowCard(container, "Quality")?.querySelectorAll("p.dr-muted") ?? [],
    ).map((note) => note.textContent);
    expect(notes).toEqual([
      "Not recorded in this version: source funnel",
      "Not recorded in this version: citation integrity",
      "Not recorded in this version: statement coverage",
      "Not recorded in this version: efficiency",
    ]);
    const empty = createContainer();
    drawFlow(empty, researchReport({ works: [] }));
    expect(flowCard(empty, "Quality")).toBeNull();
  });

  it("draws a session trace below the branch row that names it, with hostile text as text, and the other traces in a Sub-agents card", () => {
    const container = createContainer();
    const hostile = traceStep({
      name: HOSTILE,
      label: HOSTILE,
      argsSummary: HOSTILE,
      status: "failed",
    });
    const report = {
      ...twoBranchReport(true),
      subAgents: [sessionTrace("s-1", [hostile]), sessionTrace("s-9", [traceStep()])],
    };

    drawFlow(container, report);

    const branches = flowCard(container, "Branches")!;
    const traces = branches.querySelectorAll("details.dr-trace");
    expect(traces).toHaveLength(1);
    expect(traces[0].hasAttribute("open")).toBe(true);
    expect(traces[0].closest(".dr-branch")?.textContent).toContain("Pricing");
    expect(traces[0].textContent).toContain(HOSTILE);
    expect(container.querySelector("script")).toBeNull();
    expect(branches.textContent).not.toContain("sub-agent traces");
    const card = flowCard(container, "Sub-agent sessions")!;
    expect(card.hasAttribute("open")).toBe(true);
    expect(card.textContent).toContain("Task s-9");
    expect(card.textContent).not.toContain("Task s-1");
    expect(cardTitles(container)).toContain("Sub-agent sessions");
  });

  it("draws the sessions of a report without branch rows in the Sub-agents card alone", () => {
    const container = createContainer();

    drawFlow(
      container,
      buildRunFlow(
        minimalDiagnostics({
          settings: RECORDED_SETTINGS,
          executionStrategy: "thinking",
          subAgentSessions: [sessionTrace("s-5", [traceStep()])],
        }),
      ),
    );

    expect(flowCard(container, "Sub-agent sessions")?.textContent).toContain("Task s-5");
    expect(
      flowCard(container, "Sub-agent sessions")?.querySelector("details.dr-trace"),
    ).not.toBeNull();
    expect(flowCard(container, "Branches")).toBeNull();
    expect(container.textContent).not.toContain("Not recorded");
  });

  it("keeps every card open", () => {
    const container = createContainer();

    drawFlow(container, reportWithEverySection("text"));

    for (const title of ["Attention", "Run trace", "Deep Research", "Input", "Internals"]) {
      expect(flowCard(container, title)?.hasAttribute("open"), title).toBe(true);
    }
  });

  it("shows the same text as the downloaded document body, also for a saved chat with arrays, objects and booleans in its text fields", () => {
    for (const report of [
      reportWithEverySection(HOSTILE),
      wrongTypedReport(),
      fullResearchReport(),
    ]) {
      const container = createContainer();
      const reference = createContainer();

      drawFlow(container, report);
      const body = emitHtml(flowNodes(report));
      reference.innerHTML = body;

      expect(container.textContent).toBe(reference.textContent);
      expect(renderChatHtmlDocument(oneTurnChatOf(report))).toContain(body);
    }
  });

  it("draws every card of a completely recorded Deep Research flow without anchors and names no missing data", () => {
    const container = createContainer();

    drawFlow(container, fullResearchReport());

    expect(new Set(cardTitles(container))).toEqual(
      new Set([
        "Attention",
        "Timeline",
        "Branches",
        "Stages",
        "Quality",
        "Sub-agent sessions",
        "Deep Research",
        "Input",
        "Internals",
      ]),
    );
    expect(container.querySelector("[id], a[href]")).toBeNull();
    expect(container.textContent).not.toContain("Not recorded in this version");
  });
});

describe("diagnostic report modal", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  const open = (diagnostics: ReturnType<typeof minimalDiagnostics>) => {
    const messages = [askedAt(0), answeredAt(1, diagnostics)];
    const controller = new DiagnosticReportModalController(
      new App() as never,
      createTranslator("en").t,
    );
    controller.openChat({
      title: () => "Chat",
      messages: () => messages,
      journal: () => undefined,
      running: () => false,
    });
    const turn = document.querySelector<HTMLDetailsElement>("details.dr-turn")!;
    turn.open = true;
    turn.dispatchEvent(new Event("toggle"));
    return controller;
  };

  it("draws the readable view and keeps Raw for a saved run whose chunk score is a string", () => {
    const retrieval = {
      queryVariants: [],
      includedChunkIds: [],
      droppedChunkIds: [],
      filteredSourcePaths: [],
      rankedChunks: [{ id: "c1", path: "a.md", rank: 1, score: "0.5", status: "included" }, null],
    };

    const controller = open(finishedRun({}, { retrieval: retrieval as never }));

    const readable = document.querySelector(".attest-chat__diagnostic-readable");
    expect(readable?.textContent).toContain("Ranked chunks");
    expect(readable?.querySelector("table td:nth-child(4)")?.textContent).toBe("—");
    expect(document.querySelector("pre")?.hasAttribute("hidden")).toBe(true);
    controller.close();
  });

  it("keeps the stop reason of a saved sub-agent request from the saved run to the window", () => {
    const step = (stopReason: string) => ({
      kind: "request" as const,
      stopReason: stopReason as never,
    });
    const trace = sessionTrace("s-1", [step("length"), step("bogus")]);
    const container = createContainer();

    drawFlow(container, buildRunFlow(minimalDiagnostics({ subAgentSessions: [trace] })));

    expect(container.textContent).toContain("stop: length");
    expect(container.textContent).not.toContain("bogus");
    expect(container.textContent).toContain("Model output cut at its limit in s-1");
  });
});
