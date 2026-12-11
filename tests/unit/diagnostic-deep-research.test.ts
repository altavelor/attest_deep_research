import { createTranslator } from "@adapters/i18n";
import { buildRunFlow } from "@apps/obsidian/ui/diagnostics/report/chat/runFlow";
import { renderChatHtmlDocument } from "@apps/obsidian/ui/diagnostics/view/chat/render";
import { reportSections } from "@apps/obsidian/ui/diagnostics/view/sectionList";
import { branchRows } from "@apps/obsidian/ui/diagnostics/report/rows";
import { branchTableNode } from "@apps/obsidian/ui/diagnostics/view/branches";
import { emitHtml } from "@apps/obsidian/ui/diagnostics/view/emitHtml";
import { deepResearchNode } from "@apps/obsidian/ui/diagnostics/view/sections/deepResearch";
import { compact } from "@apps/obsidian/ui/diagnostics/view/tree";
import { answeredAt, askedAt, chatReportOf } from "../support/chatReport";
import { plainText, rowTexts } from "../support/reportTree";
import {
  minimalDiagnostics,
  researchReport,
  researchRun,
  researchWork,
  sessionTrace,
} from "../support/diagnosticReport";

describe("deep research branch table", () => {
  it("lists the tool counts of each work as tags with the names escaped", () => {
    const report = researchReport({
      works: [
        researchWork({
          runs: [researchRun({ tools: { search_web: 1, find_in_pages: 4, "<b>": 2 } })],
        }),
      ],
    });

    const html = emitHtml(compact([branchTableNode(branchRows(report))]));

    expect(html).toContain(
      '<div class="dr-branch-tools"><span class="dr-tag">search_web 1</span><span class="dr-tag">find_in_pages 4</span><span class="dr-tag">&lt;b&gt; 2</span></div>',
    );
  });
});

describe("deep research plan card", () => {
  it("lists the planned branches that are records, nothing for lists that are missing or hold null, and the budget", () => {
    const plan = { revision: 1, preset: "fast", limits: {} };
    const branch = {
      branchId: "b-1",
      title: "T",
      sourceScope: "web",
      priority: "high",
      enabled: true,
    };
    const card = (branches: unknown, others: object = {}) =>
      deepResearchNode({
        ...researchReport().deepResearch!,
        plan: { ...plan, branches },
        ...others,
      } as never);

    const budget = {
      consumed: [
        { dimension: "searches", used: 2, limit: 60 },
        { dimension: "evidenceItems", used: 130, limit: null },
      ],
      activeMs: 5,
      activeLimitMs: null,
      closedReason: null,
      closedDimension: null,
      openAllocations: 0,
    };
    expect(
      rowTexts(
        card([null, branch, 5, { branchId: "b-2", title: {}, sourceScope: "web" }], { budget }),
      ),
    ).toEqual([
      ["Branch", "Title", "Scope", "Priority", "Enabled"],
      ["b-1", "T", "web", "high", "true"],
      ["b-2", "—", "web", "—", "—"],
      ["searches", "2 / 60"],
      ["evidenceItems", "130 / —"],
      ["activeMs", "5 / —"],
    ]);
    const without = card("x", { hypotheses: "x", cycleDecisions: [null] });
    expect(rowTexts(without)).toEqual([["Branch", "Title", "Scope", "Priority", "Enabled"]]);
    expect(plainText(without!)).not.toContain("Hypotheses");
    expect(plainText(without!)).not.toContain("Cycles");
  });
});

it("totals parallel research runs and shows the failure from the latest completion with a reason", () => {
  const early = sessionTrace("started-later", [], {
    startedAt: "2026-01-01T00:00:01.000Z",
    completedAt: "2026-01-01T00:00:05.000Z",
  });
  const late = sessionTrace("finished-later", [], { completedAt: "2026-01-01T00:00:10.000Z" });
  const running = sessionTrace("running", [], {
    startedAt: "2026-01-01T00:00:12.000Z",
    completedAt: null,
    status: "running",
  });
  const retried = sessionTrace("retry", [], { completedAt: "2026-01-01T00:00:11.000Z" }).runs[0];
  early.runs[0].usage.webSources = [
    {
      sourceId: "ddg",
      queried: 1,
      empty: 1,
      failed: 1,
      skipped: 0,
      results: 0,
      lastFailure: "older failure",
    },
    { sourceId: "brave", queried: 1, empty: 0, failed: 0, skipped: 0, results: 3 },
  ];
  late.runs[0].usage.webSources = [
    {
      sourceId: "ddg",
      queried: 1,
      empty: 0,
      failed: 1,
      skipped: 0,
      results: 1,
      lastFailure: "<challenge>",
    },
  ];
  running.runs[0].usage.webSources = [
    {
      sourceId: "ddg",
      queried: 0,
      empty: 0,
      failed: 1,
      skipped: 0,
      results: 0,
      lastFailure: "still running",
    },
  ];
  retried.usage.webSources = [
    { sourceId: "ddg", queried: 1, empty: 1, failed: 0, skipped: 1, results: 0 },
    { sourceId: "invalid", queried: -1, empty: 0, failed: 0, skipped: 0, results: 0 },
    {
      sourceId: "provider?apiKey=fake-source",
      queried: 1,
      empty: 0,
      failed: 0,
      skipped: 0,
      results: 2,
    },
  ];
  late.runs.push(retried);
  const baseline = researchReport();
  const diagnostics = minimalDiagnostics({
    deepResearch: baseline.deepResearch!,
    subAgentSessions: [late, early, running],
  });
  const report = buildRunFlow(diagnostics);
  const htmlOf = (saved: typeof diagnostics, t?: ReturnType<typeof createTranslator>["t"]) =>
    renderChatHtmlDocument(chatReportOf([askedAt(0), answeredAt(1, saved)]), t);

  expect(
    rowTexts(reportSections(report).find(({ label }) => label === "Deep Research")?.node ?? null),
  ).toEqual([
    [
      "Source",
      "Queried",
      "Empty",
      "Failed",
      "Skipped",
      "Results",
      "Requests",
      "Failure from the latest completed run with a recorded reason",
    ],
    ["brave", "1", "0", "0", "0", "3", "1", "—"],
    ["ddg", "3", "2", "3", "1", "1", "6", "<challenge>"],
  ]);
  const html = htmlOf(diagnostics);
  expect(html).toContain("Web search sources (research runs)");
  expect(html).toContain("&lt;challenge&gt;");
  expect(html).not.toContain("fake-source");
  expect(htmlOf(minimalDiagnostics({ deepResearch: baseline.deepResearch! }))).not.toContain(
    "Web search sources (research runs)",
  );
  const french = htmlOf(diagnostics, createTranslator("fr").t);
  expect(french).toContain("Sources de recherche web (exécutions de recherche)");
  expect(french).toContain("Requêtes");
  expect(french).toContain("Échec de la dernière exécution terminée qui en a indiqué la raison");
});
