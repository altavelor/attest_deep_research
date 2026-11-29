// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@adapters/i18n";
import { DiagnosticReportModalController } from "@apps/obsidian/ui/diagnostics/modal";
import { App } from "../../support/obsidian";
import { buildDiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/build";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import {
  renderDiagnosticHtmlDocument,
  renderReport,
  reportNodes,
} from "@apps/obsidian/ui/diagnostics/view/render";
import { createContainer, installObsidianDomHelpers, resetDom } from "../../support/domHarness";
import {
  minimalDiagnostics,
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

function section(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector(`[id="${id}"]`);
}

describe("diagnostic report window", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  it("shows hostile question, finding and tool argument text as plain text", () => {
    const container = createContainer();

    renderReport(container, reportWithEverySection(HOSTILE));

    expect(container.shadowRoot).toBeNull();
    expect(container.querySelector(".dr-root")).not.toBeNull();
    expect(container.querySelector(".dr-root.dr-auto")).toBeNull();
    expect(container.querySelector("script, style")).toBeNull();
    expect(container.querySelector(".dr-question")?.textContent).toBe(HOSTILE);
    expect(section(container, "dr-attention")?.textContent).toContain(HOSTILE);
    expect(section(container, "dr-run-trace")?.textContent).toContain(
      JSON.stringify({ query: HOSTILE }),
    );
  });

  it("draws no attention card and no deep research for a report that lacks them", () => {
    const container = createContainer();

    renderReport(
      container,
      buildDiagnosticReportV3(minimalDiagnostics({ question: "Q", executionStrategy: "instant" })),
    );

    expect(section(container, "dr-attention")).toBeNull();
    expect(section(container, "dr-deep-research")).toBeNull();
    for (const id of ["dr-timeline", "dr-branches", "dr-stages"]) {
      expect(section(container, id), id).toBeNull();
    }
    const anchors = Array.from(container.querySelectorAll(".dr-nav-anchor")).map((anchor) =>
      anchor.getAttribute("href"),
    );
    expect(anchors).toEqual(["#dr-input"]);
  });

  it("draws the timeline, the branch table and the stage table open ahead of a plan card that no longer repeats them", () => {
    const container = createContainer();

    renderReport(container, twoBranchReport(true));

    const ids = Array.from(container.querySelectorAll("[id^='dr-']")).map((element) => element.id);
    const research = ["dr-timeline", "dr-branches", "dr-stages", "dr-quality", "dr-deep-research"];
    expect(ids.filter((id) => research.includes(id))).toEqual(research);
    for (const id of research) {
      expect(section(container, id)?.hasAttribute("open"), id).toBe(true);
    }
    const plan = section(container, "dr-deep-research")?.textContent ?? "";
    expect(plan).toContain("Plan revision 1");
    expect(plan).not.toContain("Works");
    expect(plan).not.toContain("Tokens by stage");
    const timeline = section(container, "dr-timeline") as HTMLElement;
    expect(timeline.querySelectorAll("td[colspan]").length).toBeGreaterThan(5);
    expect(container.querySelector("[style]")).toBeNull();
    const anchors = Array.from(container.querySelectorAll(".dr-nav-anchor")).map((anchor) =>
      anchor.getAttribute("href"),
    );
    expect(anchors).toEqual([
      "#dr-attention",
      "#dr-timeline",
      "#dr-branches",
      "#dr-stages",
      "#dr-quality",
      "#dr-deep-research",
      "#dr-input",
    ]);
    expect(section(container, "dr-branches")?.textContent).toContain("2 more works omitted");
  });

  it("names the missing groups of a report saved before times were recorded, but not for a run that never started", () => {
    const container = createContainer();

    renderReport(container, twoBranchReport(false));

    expect(section(container, "dr-timeline")?.textContent).toBe(
      "TimelineNot recorded in this version: timeline",
    );
    const headers = (id: string) =>
      Array.from(section(container, id)?.querySelectorAll("th") ?? []).map(
        (header) => header.textContent,
      );
    expect(section(container, "dr-branches")?.textContent).toContain("branch times");
    expect(section(container, "dr-stages")?.textContent).toContain("stage times");
    expect(headers("dr-branches")).not.toContain("Duration");
    expect(headers("dr-stages")).toEqual(["Stage", "Input", "Output"]);
    expect(section(container, "dr-stages")?.textContent).not.toContain("—");

    const idle = createContainer();
    renderReport(idle, researchReport({ works: [researchWork({ attempts: 0 })] }));
    expect(section(idle, "dr-branches")).not.toBeNull();
    expect(section(idle, "dr-timeline")).toBeNull();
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

    renderReport(container, report);

    const quality = section(container, "dr-quality") as HTMLElement;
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
    expect(quality.textContent).toContain("Not recorded in this version: verification");
  });

  it("names each quality group a report saved before this version lacks and draws no Quality card for a run without works", () => {
    const container = createContainer();

    renderReport(container, twoBranchReport(true));

    const notes = Array.from(
      section(container, "dr-quality")?.querySelectorAll("p.dr-muted") ?? [],
    ).map((note) => note.textContent);
    expect(notes).toEqual([
      "Not recorded in this version: source funnel",
      "Not recorded in this version: citation integrity",
      "Not recorded in this version: statement coverage",
      "Not recorded in this version: verification",
      "Not recorded in this version: efficiency",
    ]);
    const empty = createContainer();
    renderReport(empty, researchReport({ works: [] }));
    expect(section(empty, "dr-quality")).toBeNull();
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

    renderReport(container, report);

    const branches = section(container, "dr-branches")!;
    const traces = branches.querySelectorAll("details.dr-trace");
    expect(traces).toHaveLength(1);
    expect(traces[0].hasAttribute("open")).toBe(true);
    expect(traces[0].closest(".dr-branch")?.textContent).toContain("Pricing");
    expect(traces[0].textContent).toContain(HOSTILE);
    expect(container.querySelector("script")).toBeNull();
    expect(branches.textContent).not.toContain("sub-agent traces");
    const card = section(container, "dr-sub-agents")!;
    expect(card.hasAttribute("open")).toBe(true);
    expect(card.textContent).toContain("Task s-9");
    expect(card.textContent).not.toContain("Task s-1");
    const anchors = Array.from(container.querySelectorAll(".dr-nav-anchor")).map((anchor) =>
      anchor.getAttribute("href"),
    );
    expect(anchors).toContain("#dr-sub-agents");
  });

  it("draws the sessions of a report without branch rows in the Sub-agents card alone", () => {
    const container = createContainer();

    renderReport(
      container,
      buildDiagnosticReportV3(
        minimalDiagnostics({
          executionStrategy: "thinking",
          subAgentSessions: [sessionTrace("s-5", [traceStep()])],
        }),
      ),
    );

    expect(section(container, "dr-sub-agents")?.textContent).toContain("Task s-5");
    expect(section(container, "dr-sub-agents")?.querySelector("details.dr-trace")).not.toBeNull();
    expect(section(container, "dr-branches")).toBeNull();
    expect(container.textContent).not.toContain("Not recorded");
  });

  it("keeps the header and every card open", () => {
    const container = createContainer();

    renderReport(container, reportWithEverySection("text"));

    const header = section(container, "dr-header");
    expect(header?.closest("details:not([open])")).toBeNull();
    expect(header?.textContent).toContain("text");
    for (const id of [
      "dr-attention",
      "dr-run-trace",
      "dr-deep-research",
      "dr-input",
      "dr-internals",
    ]) {
      expect(section(container, id)?.hasAttribute("open"), id).toBe(true);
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

      renderReport(container, report);
      const body = emitHtml(reportNodes(report));
      reference.innerHTML = body;

      expect(container.textContent).toBe(reference.textContent);
      expect(renderDiagnosticHtmlDocument(report)).toContain(body);
    }
  });

  it("links every anchor of a completely recorded Deep Research report to one drawn section and names no missing data", () => {
    const container = createContainer();

    renderReport(container, fullResearchReport());

    const ids = Array.from(container.querySelectorAll("[id]")).map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    const links = Array.from(container.querySelectorAll('a[href^="#dr-"]')).map((link) =>
      link.getAttribute("href")?.slice(1),
    );
    expect(new Set(links)).toEqual(
      new Set([
        "dr-attention",
        "dr-timeline",
        "dr-branches",
        "dr-stages",
        "dr-quality",
        "dr-sub-agents",
        "dr-deep-research",
        "dr-input",
        "dr-internals",
      ]),
    );
    for (const id of links) expect(ids, `${id}`).toContain(id);
    expect(container.textContent).not.toContain("Not recorded in this version");
  });

  it("scrolls to the clicked section inside the report and leaves the page hash alone", () => {
    const container = createContainer();
    renderReport(container, reportWithEverySection("text"));
    const target = section(container, "dr-input") as HTMLElement;
    target.scrollIntoView = vi.fn();
    const link = container.querySelector('a[href="#dr-input"]') as HTMLElement;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });

    link.dispatchEvent(click);

    expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(click.defaultPrevented).toBe(true);
    expect(window.location.hash).toBe("");
  });
});

describe("diagnostic report modal", () => {
  beforeEach(installObsidianDomHelpers);
  afterEach(resetDom);

  const open = (diagnostics: ReturnType<typeof minimalDiagnostics>) => {
    const controller = new DiagnosticReportModalController(
      new App() as never,
      createTranslator("en").t,
    );
    controller.open(diagnostics);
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

    const controller = open(minimalDiagnostics({ retrieval: retrieval as never }));

    const readable = document.querySelector(".attest-chat__diagnostic-readable");
    expect(readable?.textContent).toContain("Ranked chunks");
    expect(readable?.querySelector("table td:nth-child(4)")?.textContent).toBe("—");
    expect(document.querySelector("pre")?.hasAttribute("hidden")).toBe(true);
    controller.close();
  });

  it("shows no saved content, only a note, in Raw and keeps the download disabled when the report cannot be built", () => {
    const secret = "sk-test-1234567890abcdefghij";
    const diagnostics = minimalDiagnostics({
      tools: secret,
      question: `key ${secret}`,
    } as never);

    const controller = open(diagnostics);

    expect(document.querySelector(".attest-chat__diagnostic-readable")?.textContent).toContain(
      "could not be drawn",
    );
    const raw = document.querySelector("pre")?.textContent ?? "";
    expect(raw).toContain("could not be built");
    expect(raw).not.toContain(secret);
    expect(
      (document.querySelector('button[title="Download readable HTML"]') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    controller.close();
  });

  it("keeps the stop reason of a saved sub-agent request from the saved run to the window", () => {
    const step = (stopReason: string) => ({
      kind: "request" as const,
      stopReason: stopReason as never,
    });
    const trace = sessionTrace("s-1", [step("length"), step("bogus")]);
    const container = createContainer();

    renderReport(
      container,
      buildDiagnosticReportV3(minimalDiagnostics({ subAgentSessions: [trace] })),
    );

    expect(container.textContent).toContain("stop: length");
    expect(container.textContent).not.toContain("bogus");
    expect(container.textContent).toContain("Model output cut at its limit in s-1");
  });
});
