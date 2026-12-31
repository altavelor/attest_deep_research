import { createResearchToolRegistry } from "@adapters/research-tools";
import {
  BranchUnavailableError,
  MainBranchRunner,
  SubAgentBranchRunner,
} from "@application/use-cases/research/deep-research";
import { pageReadingOf } from "@application/use-cases/research/deep-research/deepResearchRun";
import { SubAgentRunner } from "@application/use-cases/research/sub-agent/SubAgentRunner";
import type { ModelRoundResult } from "@core/agent";
import type { McpTurnToolset } from "@application/ports";
import type { SubAgentDelegator } from "@application/ports/subAgent";
import {
  createConversationSourceRegistry,
  registerConversationEvidence,
  resolveConversationEvidence,
} from "@core/chat/sourceRegistry";
import { researchModeRetrievalParameters, type SubAgentRunSummary } from "@core/research";
import {
  claimsField,
  countCitedUnreadWebSources,
  unreadCitedWebPageTokens,
  unreadCitedWebSourceTokens,
  unreadWebFinding,
} from "@application/use-cases/research/deep-research/branchRunner";
import { separateClaimLines } from "@core/research/deepResearch";
import { ResearchRegistry, pendingResearch, researchBranch } from "../support/deepResearch";
import { markdownSource, retrieved, webSource } from "../support/factories";
import { AT, recordingDelegator } from "../support/subAgentSessions";
import { FakeRetriever, FakeSearchProvider } from "../support/researchFakes";
import { fakeChatWebPages } from "../support/chatWebPagesFake";

const gatherWork = {
  workId: "w-1",
  branchId: "branch-1",
  cycle: 1,
  kind: "gather" as const,
  task: "T",
};

it("keeps carried citations in the branch finding and excludes them from fetch and source usage", async () => {
  const ownId = "web:fresh";
  const carriedId = `subagent:import-${"a".repeat(32)}:1`;
  const importId = `import-${"b".repeat(32)}`;
  const evidence = [ownId, carriedId].map((id, index) => ({
    conversationEvidenceId: `subagent:${importId}:${index + 1}`,
    conversationSourceId: `source-${index + 1}`,
    conversationRevisionId: `source-${index + 1}:revision-1`,
    subAgentEvidenceId: id,
    subAgentSessionId: "s-1",
    subAgentRunId: "run-of-w-1-a1",
    collectedAt: AT,
    attempt: 1,
    incomplete: false,
  }));
  const [own, carried] = evidence;
  const { delegator } = recordingDelegator({
    "run-of-w-1-a1": {
      state: "completed",
      resultRevision: 1,
      outcome: {
        run: { usage: { modelRounds: 1, toolCalls: 1 } } as SubAgentRunSummary,
        answerText: `Follow-up [${own.conversationEvidenceId}] [${carried.conversationEvidenceId}].`,
        evidence,
        importId,
      },
    },
  });
  const runner = new SubAgentBranchRunner({
    branches: pendingResearch().plan!.branches,
    delegator: () => delegator,
    resolver: {
      resolve: async () => ({
        evidence: evidence.map((entry, index) =>
          retrieved(
            entry.conversationEvidenceId,
            webSource(`https://example.com/${index}`),
            "Body",
          ),
        ),
        citations: [],
        provenance: evidence.map(({ conversationEvidenceId }, index) => ({
          evidenceId: conversationEvidenceId,
          calls: [
            { callId: conversationEvidenceId, tool: index === 0 ? "search_web" : "fetch_web_page" },
          ],
        })),
      }),
    },
    sessionOf: () => "s-1",
  });
  const work = { ...gatherWork, kind: "test" as const };
  const allocation = { ...work, attempt: 1, modelRounds: 2, searches: 2 };

  const finding = await runner.run(work, allocation, new AbortController().signal);

  expect(finding.citationTokens).toEqual([
    own.conversationRevisionId,
    carried.conversationRevisionId,
  ]);
  expect(finding.unreadCitedTokens).toEqual([own.conversationRevisionId]);
  expect(runner.usage(work.workId)).toMatchObject({ fetches: 0, sources: 1 });
});

describe("claims of a branch finding", () => {
  it("checks a quote against every passage of a source and gives none to other works or plain text", () => {
    const text = 'Found.\nKEY CLAIMS\n- Tides rise [s1r1] || "The second passage of the page."';
    const passages = [
      { token: "s1r1", text: "The first passage of the page." },
      { token: "s1r1", text: "The second passage of the page." },
    ];

    expect(claimsField(gatherWork, text, passages).claims).toEqual([
      {
        text: "Tides rise",
        citationTokens: ["s1r1"],
        quote: "The second passage of the page.",
        quoteTokens: ["s1r1"],
      },
    ]);
    expect(claimsField({ ...gatherWork, kind: "test" }, text, passages)).toEqual({});
    expect(claimsField({ ...gatherWork, kind: "follow-up" }, text, passages)).toEqual({});
    expect(claimsField(gatherWork, "Found [s1r1].", passages)).toEqual({});
  });

  it("records what storage cut from an answer on either path and reads the claims from its end", async () => {
    const note = retrieved("chunk-note-1", markdownSource("a.md"), "The moon causes the tides.");
    const registry = new ResearchRegistry();
    let reviewCitations: boolean | undefined;
    const runner = new MainBranchRunner({
      engine: {
        run: async (input) => {
          reviewCitations = input.reviewCitations;
          return {
            answerText: `${"x".repeat(30_000)}\n\nKEY CLAIMS\n- Moon [${note.id}] || "The moon causes the tides."`,
            snapshot: { evidence: [note], citations: [], provenance: [] },
          };
        },
      },
      sources: {},
      web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
      chatScope: "indexOnly",
      branches: pendingResearch().plan!.branches,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      registerAnswer: registry.finalizeAnswer,
    });
    const allocation = { ...gatherWork, attempt: 1, modelRounds: 2, searches: 2 };

    const finding = await runner.run(gatherWork, allocation, new AbortController().signal);

    expect(reviewCitations).toBe(true);
    expect(finding.text).toHaveLength(30_000);
    expect(finding.omittedChars).toBeGreaterThan(50);
    const delegated = new SubAgentBranchRunner({
      branches: pendingResearch().plan!.branches,
      delegator: () =>
        ({
          create: async () => ({ subAgentSessionId: "s-1" }),
          run: async () => ({ sessionId: "s-1", runId: "r-1" }),
          getResult: async () => ({
            state: "completed",
            resultRevision: 1,
            outcome: { run: {}, answerText: "x".repeat(30_007), evidence: [] },
          }),
        }) as unknown as SubAgentDelegator,
      resolver: { resolve: async () => ({ evidence: [], citations: [], provenance: [] }) },
      sessionOf: () => null,
    });
    expect(await delegated.run(gatherWork, allocation, new AbortController().signal)).toMatchObject(
      { omittedChars: 7 },
    );
    expect(finding.claims).toEqual([
      {
        text: "Moon",
        citationTokens: ["source-1:revision-1"],
        quote: "The moon causes the tides.",
        quoteTokens: ["source-1:revision-1"],
      },
    ]);
  });

  it("reports a restored draft's cited page as unread and still counts the page fetched for it", async () => {
    const url = "https://e.com/x";
    const call = (name: string, args: Record<string, unknown>): ModelRoundResult => ({
      items: [{ type: "toolCall", call: { id: name, name, arguments: args } }],
      stopReason: "tool_calls",
    });
    const rounds: ModelRoundResult[] = [
      call("search_web", { query: "q" }),
      { items: [{ type: "text", text: `Fact [url:${url}].` }], stopReason: "complete" },
      call("fetch_url", { url }),
      { items: [], stopReason: "error" },
    ];
    const runner = new MainBranchRunner({
      engine: new SubAgentRunner({
        toolsetFactory: createResearchToolRegistry,
        modelRound: { listModels: async () => ["m"], runRound: async () => rounds.shift()! },
        model: "m",
      }),
      sources: {
        searchProvider: {
          search: async (query) => [{ source: webSource(url), rank: 1, query }],
          fetchPage: async () => ({
            ok: true,
            url,
            finalUrl: url,
            content: "Page text",
            contentType: "text/html",
            bytes: 9,
            truncated: false,
            redirects: [],
          }),
        },
      },
      web: researchModeRetrievalParameters("thinking").web,
      chatScope: "webOnly",
      branches: [researchBranch(1, { sourceScope: "webOnly" })],
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      registerAnswer: new ResearchRegistry().finalizeAnswer,
    });
    const allocation = { ...gatherWork, attempt: 1, modelRounds: 8, searches: 2 };

    const finding = await runner.run(gatherWork, allocation, new AbortController().signal);

    expect(rounds).toEqual([]);
    expect(finding.citationTokens).toHaveLength(1);
    expect(finding).toMatchObject({
      unreadCitedTokens: finding.citationTokens,
      citedUnreadSources: 1,
      unreadSources: [url],
    });
    expect(runner.usage("w-1")).toMatchObject({ fetches: 1, evidenceItems: 1, sources: 1 });
  });

  it("keeps the sources of every claim line of a main run through the citation density rules", async () => {
    const moon = retrieved("chunk-moon-1", markdownSource("a.md"), "The moon causes the tides.");
    const sun = retrieved("chunk-sun-2", markdownSource("b.md"), "The sun adds a smaller force.");
    const answer = (first: string, second: string, gap: string) => {
      const claims = [first, second, first, second, first].map(
        (id, index) => `- Claim ${index} [${id}] || "${id === first ? moon.text : sun.text}"`,
      );
      return `Findings:\n- Tides [${first}].\n- Force [${second}].\n\nKEY CLAIMS${gap}${claims.join(gap)}`;
    };
    const registry = new ResearchRegistry();
    const runner = new MainBranchRunner({
      engine: {
        run: async () => ({
          answerText: answer(moon.id, sun.id, "\n"),
          snapshot: { evidence: [moon, sun], citations: [], provenance: [] },
        }),
      },
      sources: {},
      web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
      chatScope: "indexOnly",
      branches: pendingResearch().plan!.branches,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      registerAnswer: registry.finalizeAnswer,
    });
    const allocation = { ...gatherWork, attempt: 1, modelRounds: 2, searches: 2 };

    const finding = await runner.run(gatherWork, allocation, new AbortController().signal);

    expect(finding.text).toBe(answer("source-1:revision-1", "source-2:revision-1", "\n\n"));
    expect(finding.claims?.map((claim) => [claim.citationTokens.length, claim.quote])).toEqual(
      [moon, sun, moon, sun, moon].map((chunk) => [1, chunk.text]),
    );
    expect(separateClaimLines(`Findings.\n- Tides\n\nKEY CLAIMS\n\n- One\nNote`)).toBe(
      `Findings.\n- Tides\n\nKEY CLAIMS\n\n- One\nNote`,
    );
    expect(separateClaimLines("Findings.\r\n- Tides")).toBe("Findings.\r\n- Tides");
  });
});

it.each(["mcpOnly", "webOnly"] as const)(
  "runs a branch the %s chat scope does not cover on the MCP tools alone, and refuses it without them",
  async (chatScope) => {
    let toolContext: Parameters<
      ConstructorParameters<typeof MainBranchRunner>[0]["engine"]["run"]
    >[0]["toolContext"];
    const webPages = fakeChatWebPages();
    const runnerWith = (mcp?: McpTurnToolset) =>
      new MainBranchRunner({
        engine: {
          run: async (input) => {
            toolContext = input.toolContext;
            return {
              answerText: "Found it.",
              snapshot: { evidence: [], citations: [], provenance: [] },
            };
          },
        },
        sources: {
          retriever: new FakeRetriever({ chunks: [], citations: [], usedFallback: false }),
          searchProvider: new FakeSearchProvider(),
          webPages,
        },
        web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
        chatScope,
        branches: [researchBranch(1, { sourceScope: "indexOnly" })],
        ...(mcp ? { mcp } : {}),
        now: () => new Date("2026-01-01T00:00:00.000Z"),
        registerAnswer: new ResearchRegistry().finalizeAnswer,
      });
    const allocation = { ...gatherWork, attempt: 1, modelRounds: 2, searches: 2 };

    await runnerWith({
      tools: [],
      sources: () => [{ role: "database" }],
    } as unknown as McpTurnToolset).run(gatherWork, allocation, new AbortController().signal);

    expect(toolContext!.availability).toMatchObject({
      searchMode: "none",
      retrieverAvailable: false,
      webProviderAvailable: false,
    });
    expect(toolContext!.retriever).toBeUndefined();
    expect(toolContext!.webPages).toBe(webPages);
    expect(toolContext!.mcpEvidence).toBe(true);
    await expect(
      runnerWith().run(gatherWork, allocation, new AbortController().signal),
    ).rejects.toBeInstanceOf(BranchUnavailableError);
  },
);

describe("handed-over sources of a branch", () => {
  it("cites them after registration of its own and checks claims against their upstream quotes", async () => {
    const note = retrieved("chunk-note-1", markdownSource("a.md"), "The moon causes the tides.");
    const quote = 'Say "yes" to <the> force of the sun.';
    const work = {
      ...gatherWork,
      priorCitations: {
        "{{prior 1}}": { token: "source-7:revision-1", quote: null },
        "{{prior 2}}": { token: "source-8:revision-1", quote },
        "{{prior 3}}": { token: "source-9:revision-1", quote: null },
      },
    };
    let answer =
      `Moon [${note.id}][{{prior 1}}].\n\nKEY CLAIMS\n` +
      "- Sun adds force [{{prior 2}}] || \u201cSay 'yes' to &lt;the> force of the sun.\u201d\n" +
      "- Tides vary {{prior 1}} || \u201cNothing upstream states this at all.\u201d";
    answer += `\n${"x".repeat(30_000)} {{prior 3}}`;
    const registry = new ResearchRegistry();
    const runner = new MainBranchRunner({
      engine: {
        run: async () => ({
          answerText: answer,
          snapshot: { evidence: [note], citations: [], provenance: [] },
        }),
      },
      sources: {},
      web: { deadlineMs: 1, perSourceLimit: 1, mergedLimit: 1, maxConcurrentSources: 1 },
      chatScope: "indexOnly",
      branches: pendingResearch().plan!.branches,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      registerAnswer: registry.finalizeAnswer,
    });
    const allocation = { ...gatherWork, attempt: 1, modelRounds: 2, searches: 2 };

    const finding = await runner.run(work, allocation, new AbortController().signal);

    expect(finding.text.startsWith("Moon [source-1:revision-1] [source-7:revision-1].")).toBe(true);
    expect(finding.citationTokens).toEqual([
      "source-1:revision-1",
      "source-7:revision-1",
      "source-8:revision-1",
    ]);
    expect(finding.claims).toEqual([
      {
        text: "Sun adds force",
        citationTokens: ["source-8:revision-1"],
        quote: "Say 'yes' to &lt;the> force of the sun.",
        quoteTokens: ["source-8:revision-1"],
      },
      { text: "Tides vary", citationTokens: ["source-7:revision-1"], quote: null },
    ]);
    answer = "{{prior 99}}";
    const delegated = new SubAgentBranchRunner({
      branches: pendingResearch().plan!.branches,
      delegator: () =>
        ({
          create: async () => ({ subAgentSessionId: "s-1" }),
          run: async () => ({ sessionId: "s-1", runId: "r-1" }),
          getResult: async () => ({
            state: "completed",
            resultRevision: 1,
            outcome: { run: {}, answerText: answer, evidence: [] },
          }),
        }) as unknown as SubAgentDelegator,
      resolver: { resolve: async () => ({ evidence: [], citations: [], provenance: [] }) },
      sessionOf: () => null,
    });
    for (const emptied of [runner, delegated]) {
      await expect(emptied.run(work, allocation, new AbortController().signal)).rejects.toThrow(
        "The branch produced no findings.",
      );
    }
  });
});

describe("unread web sources of a branch", () => {
  it("keeps at most five distinct addresses within the length bound and drops opened pages", () => {
    const page = (id: string, url: string) => retrieved(id, webSource(url), "Body");
    const evidence = [
      page("opened", "https://e.test/opened"),
      page("long", `https://e.test/${"x".repeat(500)}`),
      ...Array.from({ length: 7 }, (_, index) => page(`p-${index}`, `https://e.test/${index}`)),
      page("again", "https://e.test/0"),
    ];
    const urls = unreadWebFinding(
      {
        evidence,
        citations: [],
        provenance: [{ evidenceId: "opened", calls: [{ callId: "c", tool: "fetch_web_page" }] }],
      },
      new Set(),
    ).unreadSources;
    expect(urls).toEqual([0, 1, 2, 3, 4].map((index) => `https://e.test/${index}`));
  });
});

describe("cited unread web sources of a branch", () => {
  it("counts only the cited pages that were never opened, beyond the bound of the listed addresses", () => {
    const page = (id: string, url: string) => retrieved(id, webSource(url), "Body");
    const evidence = [
      page("opened", "https://e.test/opened"),
      ...Array.from({ length: 7 }, (_, index) => page(`p-${index}`, `https://e.test/${index}`)),
    ];
    const snapshot = {
      evidence,
      citations: [],
      provenance: [
        { evidenceId: "opened", calls: [{ callId: "c", tool: "fetch_web_page" as const }] },
      ],
    };
    const cited = new Set(["opened", "p-0", "p-6", "p-9"]);
    const revisionOf = new Map(evidence.map((chunk) => [chunk.id, `r-${chunk.id}`]));

    expect(countCitedUnreadWebSources(snapshot, cited)).toBe(2);
    expect(
      unreadCitedWebSourceTokens(snapshot, cited, revisionOf, ["r-opened", "r-p-0", "r-p-6"]),
    ).toEqual(["r-p-0", "r-p-6"]);
    expect(unreadCitedWebSourceTokens(snapshot, cited, revisionOf, ["r-opened", "r-p-6"])).toEqual([
      "r-p-6",
    ]);
    const chunks = [evidence[0]!, evidence[1]!, evidence[7]!];
    expect(unreadCitedWebPageTokens(snapshot, chunks, ["opened", "p-6"])).toEqual(["p-6"]);
    const forms = [
      page("search-hit", "https://www.e.test/guide/"),
      page("fetched", "https://e.test/guide"),
    ];
    const { registry, revisionIdByEvidenceId } = registerConversationEvidence(
      createConversationSourceRegistry(),
      forms,
      AT,
    );
    const shared = [...new Set(revisionIdByEvidenceId.values())];
    const read = {
      evidence: forms,
      citations: [],
      provenance: [
        { evidenceId: "fetched", calls: [{ callId: "c", tool: "fetch_web_page" as const }] },
      ],
    };
    expect(shared).toHaveLength(1);
    expect(
      unreadCitedWebSourceTokens(
        read,
        new Set(revisionIdByEvidenceId.keys()),
        revisionIdByEvidenceId,
        shared,
      ),
    ).toEqual([]);
    expect(
      unreadCitedWebPageTokens(read, resolveConversationEvidence(registry, shared), shared),
    ).toEqual([]);
    const apart = new Map(forms.map((chunk) => [chunk.id, `r-${chunk.id}`]));
    expect(
      unreadCitedWebSourceTokens(read, new Set(["search-hit"]), apart, ["r-search-hit"]),
    ).toEqual([]);
    expect(unreadWebFinding(snapshot, cited).unreadSources).toHaveLength(5);
    expect(countCitedUnreadWebSources(snapshot, new Set())).toBe(0);
  });
});

describe("how the branches of a run read pages", () => {
  it("reads web pages through the index only when the run reads the web, and MCP results where the store keeps them", () => {
    const indexed = fakeChatWebPages();
    const direct = { ...fakeChatWebPages(), direct: true };
    const mcp = (role: "web-search" | "actions") =>
      ({ sources: () => [{ role }] }) as unknown as McpTurnToolset;

    expect([
      pageReadingOf(true, indexed, undefined),
      pageReadingOf(true, direct, mcp("web-search")),
      pageReadingOf(false, indexed, mcp("web-search")),
      pageReadingOf(false, direct, mcp("web-search")),
      pageReadingOf(false, indexed, mcp("actions")),
      pageReadingOf(false, indexed, undefined),
      pageReadingOf(false, undefined, mcp("web-search")),
    ]).toEqual([
      { pageReading: "indexed" },
      {},
      { pageReading: "mcp-indexed" },
      { pageReading: "mcp-direct" },
      {},
      {},
      {},
    ]);
  });
});
