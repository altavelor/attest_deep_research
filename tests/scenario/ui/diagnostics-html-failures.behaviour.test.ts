// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { buildDiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/build";
import { emitDom } from "@apps/obsidian/ui/diagnostics/view/emitDom";
import { attentionItems } from "@apps/obsidian/ui/diagnostics/report/attention";
import { attentionNode } from "@apps/obsidian/ui/diagnostics/view/sections/attention";
import { headerNode } from "@apps/obsidian/ui/diagnostics/view/sections/header";
import { inputNode } from "@apps/obsidian/ui/diagnostics/view/sections/input";
import { internalsNode } from "@apps/obsidian/ui/diagnostics/view/sections/internals";
import { navNode } from "@apps/obsidian/ui/diagnostics/view/sections/nav";
import { runTraceNode } from "@apps/obsidian/ui/diagnostics/view/sections/runTrace";
import type { ReportNode } from "@apps/obsidian/ui/diagnostics/view/tree";
import { DiagnosticReportV3 } from "@apps/obsidian/ui/diagnostics/report/types";
import { ContextDiagnostics } from "@core/diagnostics";
import { createContainer, resetDom } from "../../support/domHarness";
import { wrongTypedReport } from "../../support/diagnosticReport";

const HOSTILE = "<script>alert(\"x\")</script> & 'quoted'";

function parse(node: ReportNode | null): HTMLElement {
  const host = createContainer();
  if (node) emitDom(host, [node]);
  return host;
}

function diagnostics(overrides: Partial<ContextDiagnostics> = {}): ContextDiagnostics {
  return {
    contextMode: "include",
    explicitSources: [],
    mentionSources: [],
    activeSources: [],
    graph: {
      enabled: false,
      source: "none",
      depth: 0,
      rootPaths: [],
      included: [],
      dropped: [],
      unresolved: [],
      limits: {
        maxForwardLinksPerRoot: 0,
        maxEmbedsPerRoot: 0,
        maxBacklinksPerRoot: 0,
        maxGraphCandidatesTotal: 0,
      },
    },
    retrieval: {
      queryVariants: [],
      includedChunkIds: [],
      droppedChunkIds: [],
      filteredSourcePaths: [],
    },
    budget: { usedTokens: 0, groups: [] },
    tools: [],
    warnings: [],
    ...overrides,
  };
}

function failingReport(): DiagnosticReportV3 {
  return buildDiagnosticReportV3(
    diagnostics({
      question: HOSTILE,
      modelName: HOSTILE,
      executionStrategy: "thinking",
      toolCapabilities: {
        calls: false,
        choiceRequired: false,
        choiceSpecific: false,
        parallelCalls: false,
      },
      warnings: [HOSTILE],
      thinking: {
        policyReason: "tool-calls-unsupported",
        requiredTools: [],
        satisfiedTools: [],
        repairedTools: [],
        rounds: 0,
        totalCalls: 0,
        duplicateCalls: 0,
        duplicatedCost: false,
        fallbackReason: HOSTILE,
        unknownCitationIds: [HOSTILE],
      },
      retrieval: {
        queryVariants: [HOSTILE],
        includedChunkIds: [],
        droppedChunkIds: [],
        filteredSourcePaths: [],
        rankedChunks: [{ id: "chunk-1", path: HOSTILE, rank: 1, score: 0.5, status: "included" }],
      },
      index: { status: "error", available: false, errorMessage: HOSTILE },
      run: {
        runId: "run-1",
        answerId: "answer-1",
        status: "failed",
        startedAt: "2026-06-21T10:00:00.000Z",
        durationMs: 500,
        lastPhase: "reasoning",
        timeline: [],
      },
    }),
  );
}

describe("diagnostic html rendering of a failing report", () => {
  afterEach(resetDom);

  it("escapes untrusted question, model name and fallback text in the header", () => {
    const report = failingReport();
    const header = parse(headerNode(report));

    expect(header.querySelector("script")).toBeNull();
    expect(header.querySelector(".dr-question")?.textContent).toBe(HOSTILE);
    const badges = Array.from(header.querySelectorAll(".dr-badges .dr-badge")).map(
      (badge) => badge.textContent,
    );
    expect(badges).toContain(HOSTILE);
    expect(badges).toContain(`fallback: ${HOSTILE}`);
  });

  it("renders each attention item with a severity class, its code badge and escaped detail", () => {
    const report = failingReport();
    const items = attentionItems(report);
    const container = parse(attentionNode(items));

    expect(container.querySelector("script")).toBeNull();
    const callouts = Array.from(container.querySelectorAll(".dr-callout"));
    expect(callouts.length).toBe(items.length);
    expect(items.length).toBeGreaterThan(0);
    const classes = { error: "danger", warning: "warning", info: "neutral" };
    for (const [index, element] of callouts.entries()) {
      const source = items[index];
      expect(element.classList.contains(`dr-callout-${classes[source.severity]}`)).toBe(true);
      expect(element.querySelector(".dr-attention-head strong")?.textContent).toBe(source.title);
      expect(element.querySelector(".dr-attention-detail")?.textContent).toBe(source.detail);
      expect(element.querySelector(".dr-attention-head .dr-badge")?.textContent).toBe(source.code);
    }
    expect(container.querySelector(".dr-attention-summary")?.textContent).toBe(
      "3 errors · 1 warning · 1 note",
    );
    const links = Array.from(container.querySelectorAll("a.dr-attention-link"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#dr-input", "#dr-input"]);
  });

  it("says nothing needs attention for a clean report and lists only the sections it renders", () => {
    const report = buildDiagnosticReportV3(diagnostics({ executionStrategy: "instant" }));

    expect(parse(attentionNode(attentionItems(report))).textContent).toBe("No issues detected.");
    const anchors = Array.from(parse(navNode(report)).querySelectorAll(".dr-nav-anchor")).map(
      (anchor) => anchor.textContent,
    );
    expect(anchors).toEqual(["Input"]);
  });

  it("escapes untrusted index errors, warnings and chunk paths in the input card", () => {
    const container = parse(inputNode(failingReport()));

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector(".dr-callout-danger")?.textContent).toContain(HOSTILE);
    expect(container.querySelector(".dr-callout-warning li")?.textContent).toBe(HOSTILE);
    const chunkCells = Array.from(container.querySelectorAll("table.dr-table td")).map(
      (cell) => cell.textContent,
    );
    expect(chunkCells).toContain(HOSTILE);
    expect(container.querySelector("ul.dr-list li")?.textContent).toBe(HOSTILE);
  });

  it("omits optional input sub-sections that the report does not carry", () => {
    const container = parse(
      inputNode(buildDiagnosticReportV3(diagnostics({ executionStrategy: "instant" }))),
    );
    const headings = Array.from(container.querySelectorAll(".dr-sub")).map(
      (heading) => heading.textContent,
    );

    expect(headings).toContain("Thinking policy");
    expect(headings).not.toContain("Index");
    expect(headings).not.toContain("Warnings");
    expect(headings).not.toContain("Ranked chunks");
    expect(headings).not.toContain("Web search (preflight)");
  });

  it("draws the settings of a run by its mode and says when an old report recorded none", () => {
    const settings = {
      chatModelProfileId: "model-1",
      searchMode: "indexOnly",
      contextMode: "include",
      researchMode: "instant",
      thinkingLevel: "thorough",
      researchDepth: "conservative",
      researchDepthBinding: "r1:thorough",
      researchPlanMode: "r1:propose",
    };
    const labelsOf = (runMode: "instant" | "thinking" | "deep-research"): string[] =>
      Array.from(
        parse(
          inputNode(buildDiagnosticReportV3(diagnostics({ settings: { ...settings, runMode } }))),
        ).querySelectorAll(".dr-facts dt"),
      ).map((label) => label.textContent ?? "");
    const common = ["Run mode", "Model", "Search mode", "Context mode", "Research mode"];

    expect(labelsOf("instant")).toEqual(expect.arrayContaining(common));
    expect(labelsOf("instant")).not.toContain("Thinking level");
    expect(labelsOf("instant")).not.toContain("Research depth");
    expect(labelsOf("thinking")).toContain("Thinking level");
    expect(labelsOf("thinking")).not.toContain("Research depth");
    expect(labelsOf("deep-research")).toEqual(
      expect.arrayContaining(["Research depth", "Depth binding", "Plan mode"]),
    );
    expect(labelsOf("deep-research")).not.toContain("Thinking level");
    expect(labelsOf("deep-research")).not.toContain("Index");
    expect(parse(inputNode(buildDiagnosticReportV3(diagnostics()))).textContent).toContain(
      "Not recorded in this version: Settings of this run",
    );
  });

  it("renders unknown citation ids as escaped code chips in the internals card", () => {
    const container = parse(internalsNode(failingReport()));

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector(".dr-callout-danger code")?.textContent).toBe(HOSTILE);
  });

  it("renders no internals card when the report has no internals data", () => {
    expect(
      internalsNode(buildDiagnosticReportV3(diagnostics({ executionStrategy: "instant" }))),
    ).toBeNull();
  });

  it("renders answer citation statistics and omits them for legacy diagnostics", () => {
    const report = buildDiagnosticReportV3(
      diagnostics({
        answer: {
          characters: 20,
          words: 4,
          sentences: 1,
          citations: {
            occurrences: 2,
            uniqueLabels: 1,
            per100Words: 50,
            sentenceCoverage: 100,
            maxLabelsPerSentence: 1,
            byLabel: { "source-1": 2 },
            uncitedPromptSourceIds: ["source-2"],
            collapsedOccurrences: 1,
            verificationRan: true,
            unknownCitationIds: [],
            unverifiedCitations: [],
          },
        },
      }),
    );
    const text = parse(internalsNode(report)).textContent;
    expect(text).toContain("Answer and citations");
    expect(text).toContain("source-1: 2");
    expect(text).toContain("source-2");
    expect(internalsNode(buildDiagnosticReportV3(diagnostics()))).toBeNull();
  });

  it("renders a rich trace with stream, probe audit, web results, and answer delivery", () => {
    const report = failingReport();
    const mutable = report as unknown as {
      model: Record<string, unknown>;
      request: Record<string, unknown>;
      reasoning: Record<string, unknown>;
      answer: Record<string, unknown>;
    };
    mutable.model.toolCapabilities = {
      calls: true,
      choiceRequired: true,
      choiceSpecific: false,
      parallelCalls: true,
      provenance: { calls: "probe" },
      probe: {
        ranAt: "2026-08-01T00:00:00.000Z",
        modelName: "model",
        apiFormat: "openai-compatible",
        results: { required: ["search_index"], specific: [], auto: ["search_index"] },
        rawCapabilities: {
          calls: false,
          choiceRequired: true,
          choiceSpecific: false,
          parallelCalls: true,
        },
      },
    };
    mutable.request.web = {
      queryStrategy: "freshness",
      queries: ["latest retrieval research"],
      results: [{ status: "included" }, { status: "dropped" }],
      finalPrompt: { usedTokens: 42 },
    };
    mutable.reasoning.stream = {
      protocol: "responses",
      protocolSource: "probe",
      observedDialects: ["reasoning"],
      frameCount: 10,
      malformedFrameCount: 1,
      reasoningDeltaCount: 2,
      textDeltaCount: 3,
      toolDeltaCount: 1,
      terminalEventObserved: false,
      firstByteMs: 120,
      warnings: ["stream warning"],
    };
    mutable.reasoning.attempts = [
      {
        attempt: 1,
        protocol: "responses",
        status: "failed",
        outputEmitted: true,
        errorCode: "timeout",
      },
    ];
    mutable.answer.projection = {
      reasoningSegments: 2,
      checkpointsCreated: 1,
      finalAnswersCommitted: 1,
      bufferedTextChars: 20,
    };
    mutable.answer.delivery = {
      projectorEventsReceived: 4,
      uiPatchesApplied: 3,
      markdownRenders: 2,
      coalescedUpdates: 1,
      persistenceStatus: "saved",
    };
    mutable.answer.unverifiedCitations = ["citation-1"];

    const input = parse(inputNode(report));
    const internals = parse(internalsNode(report));

    expect(input.textContent).toContain("Web search (preflight)");
    expect(input.textContent).toContain("1 included / 1 dropped of 2");
    expect(input.textContent).toContain("Probe overridden by manual settings.");
    expect(internals.textContent).toContain("responses (probe)");
    expect(internals.textContent).toContain("stream warning");
    expect(internals.textContent).toContain("timeout");
    expect(internals.textContent).toContain("Persistence");
    expect(internals.textContent).toContain("citation-1");
  });

  it("renders actionable round details for continuation, empty search, and failed tool calls", () => {
    const report = failingReport();
    (report.reasoning as unknown as Record<string, unknown>).thinkingLoop = {
      rounds: [
        {
          round: 2,
          phase: "repair",
          toolCalls: [
            {
              name: "search_web",
              arguments: { query: "x".repeat(200) },
              status: "success",
              resultPreview: JSON.stringify({ results: [] }),
              resultBytes: 1250,
            },
            { name: "fetch_web_page", arguments: {}, status: "failed", reason: "timeout" },
          ],
          reasoningSegments: [{ text: "Need another source" }],
          hadTextOutput: true,
          classification: "final",
          promptDelta: {
            viaContinuation: true,
            toolChoice: "auto",
            messages: [
              {
                role: "tool",
                chars: 40,
                toolCallId: "call-1",
                toolCallNames: ["search_web"],
                truncatedChars: 5,
                content: "result",
              },
            ],
          },
        },
      ],
      stopReasons: ["completed"],
    };

    const trace = parse(runTraceNode(report));
    expect(trace.querySelector(".dr-trace-round")?.hasAttribute("open")).toBe(true);
    expect(trace.textContent).toContain("continuation");
    expect(trace.textContent).toContain("timeout");
    expect(trace.textContent).toContain("text output → final");
    expect(trace.querySelector(".dr-trace-call.dr-is-empty")).not.toBeNull();
    expect(trace.querySelector(".dr-trace-call.dr-is-failed")).not.toBeNull();
    expect(trace.querySelector(".dr-trace-args")?.textContent).toContain("…");
  });

  it("renders context budget groups and source statuses for an operator to inspect", () => {
    const report = failingReport();
    const mutable = report as unknown as {
      preflight: { context: Record<string, unknown> };
    };
    mutable.preflight.context = {
      budget: {
        usedTokens: 900,
        limitTokens: 1000,
        utilizationPct: 90,
        groups: [
          {
            name: "Explicit",
            usedTokens: 500,
            allocatedTokens: 600,
            includedItems: 1,
            droppedItems: 0,
          },
          { name: "Retrieved", usedTokens: 400, droppedItems: 2 },
        ],
      },
      sources: [
        {
          path: `Notes/${"very-long-folder/".repeat(5)}source.md`,
          role: "explicit",
          status: "included",
          includedTokens: 500,
        },
        { path: "Notes/missing.md", role: "retrieved", status: "failed" },
        { path: "Notes/ignored.md", role: "graph", status: "dropped" },
      ],
    };

    const input = parse(inputNode(report));
    expect(input.textContent).toContain("900 / 1000 tokens (90%)");
    expect(input.textContent).toContain("Explicit");
    expect(input.textContent).toContain("Retrieved");
    expect(input.querySelectorAll(".dr-badge-success")).not.toHaveLength(0);
    expect(input.querySelectorAll(".dr-badge-danger")).not.toHaveLength(0);
    expect(input.querySelectorAll(".dr-badge-neutral")).not.toHaveLength(0);
    expect(input.textContent).toContain("…");
  });

  it("uses safe header fallbacks when a run has no question, model, or identifiers", () => {
    const report = buildDiagnosticReportV3(diagnostics({ executionStrategy: "instant" }));
    const header = parse(headerNode(report));

    expect(header.querySelector(".dr-question")?.textContent).toBe("(no question recorded)");
    expect(header.querySelector(".dr-badges")?.textContent).toContain("unknown");
    expect(header.querySelector(".dr-meta")).toBeNull();
    expect(header.querySelector(".dr-metrics")).toBeNull();
    expect(parse(headerNode(wrongTypedReport())).querySelector(".dr-question")?.textContent).toBe(
      "(no question recorded)",
    );
    expect(parse(headerNode(failingReport())).querySelector(".dr-metrics")).not.toBeNull();
  });
});
