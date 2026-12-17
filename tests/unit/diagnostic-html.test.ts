import { renderChatHtmlDocument } from "@apps/obsidian/ui/diagnostics/view/chat/render";
import {
  answeredAt,
  askedAt,
  chatReportOf,
  diagnosticsHtml,
  finishedRun,
  sectionedPrompt,
} from "../support/chatReport";
import { ContextDiagnostics } from "@core/diagnostics";
import { deepResearchTurnDiagnostics, emptyBudgetState } from "@core/research/deepResearch";
import {
  finishedReport,
  pendingResearch,
  researchBranch,
  researchPlan,
} from "../support/deepResearch";

function diagnosticFixture(): ContextDiagnostics {
  return {
    reportSchemaVersion: 2,
    contextMode: "include",
    question: "What is the meaning of life?",
    modelName: "gpt-4o",
    modelApiFormat: "openai-compatible",
    searchMode: "indexOnly",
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
    budget: { usedTokens: 10, groups: [] },
    tools: [],
    warnings: ["hostile <script>alert(1)</script>"],
    run: {
      runId: "run-1",
      answerId: "answer-1",
      status: "completed",
      startedAt: "2026-06-21T10:00:00.000Z",
      durationMs: 1200,
      lastPhase: "persistence",
      timeline: [
        { offsetMs: 0, type: "run.started" },
        { offsetMs: 1200, type: "run.completed", status: "success" },
      ],
    },
    stream: {
      protocol: "chat-completions",
      protocolSource: "profile",
      observedDialects: ["reasoning_content"],
      frameCount: 4,
      malformedFrameCount: 0,
      ignoredEventCount: 0,
      reasoningDeltaCount: 2,
      textDeltaCount: 1,
      toolDeltaCount: 0,
      synthesizedStartCount: 1,
      synthesizedEndCount: 1,
      aliasConflictCount: 0,
      terminalEventObserved: true,
      doneMarkerObserved: true,
      warnings: [],
    },
  };
}

describe("readable diagnostic HTML (v3)", () => {
  it("exports escaped self-contained HTML without executable or remote resources", () => {
    const html = diagnosticsHtml(diagnosticFixture());
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Attest");

    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/(?:src|href)=["']https?:/);
  });

  it("lays out the question in the turn row and the open reference cards without anchors", () => {
    const html = diagnosticsHtml(diagnosticFixture());
    expect(html).toContain('<span class="dr-turn-question">What is the meaning of life?</span>');
    expect(html).not.toContain("<nav");
    expect(html).not.toContain('href="#');
    expect(html).not.toContain(' id="dr-');
    expect(html).toMatch(/<details class="dr-card" open=""><summary class="dr-card-title">Input</);
    expect(html).toMatch(
      /<details class="dr-card" open=""><summary class="dr-card-title">Internals</,
    );
    expect(html).not.toContain(">Timeline<");
  });

  it("renders the per-round incremental prompt delta", () => {
    const diagnostics = diagnosticFixture();
    diagnostics.thinking = {
      policyReason: "thinking-eligible",
      requiredTools: [],
      satisfiedTools: [],
      repairedTools: [],
      rounds: 2,
      totalCalls: 1,
      duplicateCalls: 0,
      duplicatedCost: false,
      phases: ["bootstrap", "research"],
      promptDeltas: [
        {
          round: 1,
          toolChoice: '{"type":"auto"}',
          messages: [{ role: "user", chars: 24, content: "system prompt <contents>" }],
        },
        {
          round: 2,
          toolChoice: '{"type":"auto"}',
          messages: [{ role: "tool", chars: 100, toolCallId: "call-1" }],
        },
      ],
    };
    const html = diagnosticsHtml(diagnostics);

    const traces = html.match(/<details class="dr-trace-prompt">.*?<\/details>/gs) ?? [];
    expect(traces).toHaveLength(2);
    expect(traces[0]).toContain("Prompt Δ · 1 message(s)");
    expect(traces[0]).not.toContain("system prompt");
    expect(traces[1]).toContain("call-1");
  });

  it("is a self-contained single HTML file with inlined CSS", () => {
    const html = diagnosticsHtml(diagnosticFixture());
    expect(html).toContain("<style>");
    expect(html).toContain(".dr-root");
    expect(html).toContain('class="dr-root dr-auto"');
    expect(html).not.toMatch(/<link\s+rel=["']stylesheet/);
    expect(html).not.toMatch(/@import\s+url\(/);
  });

  it("holds every flow of a chat under a closed turn together with the chat styles", () => {
    const html = renderChatHtmlDocument(
      chatReportOf([
        askedAt(0),
        answeredAt(
          1,
          finishedRun(
            { status: "failed" },
            {
              prompt: {
                system: null,
                history: null,
                input: [{ role: "user", text: "q", chars: 1 }],
              },
            },
          ),
        ),
        askedAt(2),
        answeredAt(3, finishedRun({}, { prompt: sectionedPrompt([["citation-policy", "cite"]]) })),
      ]),
    );

    const turns = html.match(/<details class="dr-turn[^>]*>/g) ?? [];
    expect(turns).toHaveLength(2);
    expect(turns.filter((tag) => tag.includes("open"))).toEqual([]);
    expect(html.match(/Settings of this run/g)).toHaveLength(2);
    expect(html).toContain(".dr-root .dr-turn-bad");
    expect(html).toContain('<details><summary class="dr-lazy-title">Prompt of this turn');
    expect(html).toContain(".dr-root .dr-prompt-text");
    expect(html).toContain(".dr-root .dr-prompt-section");
    expect(html).toContain(
      '<details><summary class="dr-lazy-title">Citation policy<span class="dr-muted">4 characters</span></summary><pre class="dr-prompt-text">cite</pre></details>',
    );
    expect(html).toContain("<title>Diagnostic report · Chat “Chat”</title>");
    expect(html).not.toContain(' id="dr-');
  });

  it("renders the deep research block with its budget closure, stage tokens and escaped titles", () => {
    const pending = pendingResearch(
      researchPlan([researchBranch(1, { title: "<img src=x onerror=alert(1)>" })]),
    );
    const after = {
      ...pending,
      phase: "failed" as const,
      report: { ...finishedReport("Report"), summaryFailure: "The report came back <empty>." },
      budget: {
        ...emptyBudgetState(),
        closed: { reason: "exhausted" as const, dimension: "searches" },
      },
    };
    const deepResearch = deepResearchTurnDiagnostics({
      turnKind: "decision",
      before: pending,
      after,
      runs: new Map(),
    });
    const html = diagnosticsHtml({
      ...diagnosticFixture(),
      deepResearch: {
        ...deepResearch,
        tokensByStage: [{ stage: "writing", inputTokens: 40, outputTokens: 9 }],
      },
    });
    expect(html).toContain('<summary class="dr-card-title">Deep Research</summary>');
    expect(html).toContain("exhausted searches");
    expect(html).toContain("<tr><td>writing</td><td>40</td><td>9</td></tr>");
    expect(html).toContain("<dt>Summary failure</dt><dd>The report came back &lt;empty&gt;.</dd>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img src=x");
  });

  it("renders the MCP servers and calls as escaped tables and nothing for a turn without MCP", () => {
    expect(diagnosticsHtml(diagnosticFixture())).not.toContain(">MCP</summary>");
    const html = diagnosticsHtml({
      ...diagnosticFixture(),
      mcp: {
        servers: [
          {
            id: "t",
            name: "<b>Tracker</b>",
            transport: "stdio",
            endpoint: "npx",
            enabledInChat: true,
            offeredTools: 1,
            toolApproval: "ask",
          },
        ],
        calls: [
          {
            server: "<b>Tracker</b>",
            item: "search",
            itemKind: "tool",
            durationMs: 12,
            ok: false,
            errorCode: "mcp-call-declined",
            approval: "asked",
          },
          {
            server: "",
            item: "… 3 more",
            itemKind: "tool",
            durationMs: 0,
            ok: true,
            approval: "none",
          },
        ],
        omittedTools: 0,
      },
    });
    expect(html).toContain('<summary class="dr-card-title">MCP</summary>');
    expect(html).toContain(
      "<tr><td>&lt;b&gt;Tracker&lt;/b&gt;</td><td>search</td><td>tool</td><td>12</td><td>mcp-call-declined</td><td>asked</td></tr>",
    );
    expect(html).toContain("<p>… 3 more call(s) not recorded</p>");
    expect(html).not.toContain("<b>Tracker");
  });
});
