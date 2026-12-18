import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@shared";

import type { SubAgentExecutionRequest, SubAgentPreparedImport } from "@application/ports";
import { ChatSubAgentEvidenceBridge } from "@application/use-cases/chat";
import { preferredPriorEvidence } from "@application/use-cases/sub-agent/executionRequest";
import { normalizeWebUrl, planSubAgentImport } from "@application/use-cases/sub-agent/importPlan";
import { removeOrphanSubAgentAliases } from "@core/chat/subAgentAliases";
import type { ConversationSourceRegistry } from "@core/chat/sourceRegistry";
import {
  applySubAgentTransition,
  MAX_IMPORTED_ANSWER_CHARS,
  readSubAgentImportItems,
  recoverSubAgentState,
  rewriteSubAgentCitations,
  subAgentAliasPrefix,
  toValidatedJson,
  type SubAgentImportRecord,
  type ValidatedJsonValue,
} from "@core/research";
import {
  admitSubAgentEvidence,
  MAX_IMPORTED_PAGE_CHARS,
  parseSubAgentChildEvidence,
} from "@core/research/subAgent/importItems";
import { withholdMcpText } from "@core/retrieval";
import { PAGE_INLINE_CHARS } from "@core/web";
import { settle } from "../support/async";
import { subAgentSection } from "../support/chatDocuments";
import {
  applyAll,
  AT,
  childEvidence,
  executionResult,
  FakeBudgetOwner,
  FakeChatRegistry,
  importHarness,
  launchChild,
  managerHarness,
  managerParts,
  readySubAgentRecord,
  runToImport,
  scopedGrant,
  sourcePolicy,
} from "../support/subAgentSessions";
import { IMPORT_TIMEOUT_MS, SubAgentExecutionAdapter } from "@application/use-cases/sub-agent";
import { scriptedModelRounds } from "../support/researchFakes";
import { markdownSource, mcpWebSource, retrieved, webSource } from "../support/factories";
import { runPastDeadline } from "../support/timers";
import { redactSensitiveText } from "@shared";

vi.mock("@shared", async (importOriginal) => {
  const { withGlobalTimers } = await import("../support/timers");
  return withGlobalTimers(await importOriginal<typeof import("@shared")>());
});

function result(answerText: string, evidence = [childEvidence("e1")], incomplete = false) {
  return { ...executionResult(answerText), evidence, incomplete };
}

function importDeltas(harness: { writer: { deltas: { entity: string; fields?: unknown }[] } }) {
  return harness.writer.deltas
    .filter((delta) => delta.entity === "import")
    .map((delta) => delta.fields as Partial<SubAgentImportRecord>);
}

type ImportHarness = ReturnType<typeof importHarness>;

function epoch(harness: ImportHarness, deliveryEpoch: number) {
  harness.probes.epoch = deliveryEpoch;
  return harness.delegator("grant-1", deliveryEpoch);
}

function forgeImport(
  harness: ImportHarness,
  change: (entry: SubAgentImportRecord) => SubAgentImportRecord,
): void {
  const { store } = managerParts(harness.manager);
  store.putImport(change(store.state!.imports.at(-1)!));
}

async function launchWith(
  harness: ReturnType<typeof importHarness>,
  resources?: string[],
  delegator = harness.delegator(),
) {
  const session = await delegator.create({
    createRequestId: "create-a",
    title: "Task",
    ...(resources ? { resources } : {}),
  });
  const receipt = await delegator.run(
    session.subAgentSessionId,
    { type: "initial", task: "Find X" },
    "submit-a",
  );
  return { delegator, sessionId: session.subAgentSessionId, runId: receipt.runId };
}

describe("sub-agent evidence import", () => {
  it("prioritizes evidence cited within the bounded previous result over uncited references", () => {
    const evidence = Array.from({ length: 22 }, (_, index) => ({
      conversationEvidenceId: `subagent:import-${"a".repeat(32)}:${index + 1}`,
      conversationSourceId: `source-${index + 1}`,
      conversationRevisionId: `source-${index + 1}:revision-1`,
      subAgentEvidenceId: `p${index}`,
      subAgentSessionId: "s-1",
      subAgentRunId: "r-1",
      collectedAt: AT,
      attempt: 1,
      incomplete: false,
    }));
    const [cited, afterCut] = evidence;
    const result = `[${cited.conversationEvidenceId}] ${"x".repeat(4_000)} [${afterCut.conversationEvidenceId}]`;

    expect(preferredPriorEvidence(evidence, result)).toEqual([cited, ...evidence.slice(-19)]);
  });

  it("U1: rewrites every citation-bearing field to this import's aliases", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness, ["example.com"]);
    harness.execution.finish(
      0,
      result(
        "A [e1] B [url:https://example.com/e1] C [parent-src] D [e2] [a note] token=[redacted] [src-9].",
        [
          childEvidence("e1"),
          childEvidence("e2", { source: { kind: "web", url: "https://other.org/x", title: "O" } }),
        ],
      ),
    );
    await settle();

    const state = await delegator.getResult(sessionId, runId);
    expect(state.state).toBe("completed");
    if (state.state !== "completed") return;
    const alias = state.outcome.evidence[0].conversationEvidenceId;
    expect(state.outcome.evidence).toHaveLength(1);
    expect(state.outcome.answerText).toBe(
      `A [${alias}] B [${alias}] C [source unavailable] D [source unavailable] [a note] token=[redacted] [source unavailable].`,
    );
    expect(state.outcome.run.resultSummary).toBe(state.outcome.answerText);
    expect(JSON.stringify(state.outcome)).not.toMatch(/\[(e1|e2|parent-src|url:[^\]]*)\]/);
    expect(harness.chat.registry.sources[0].id).toBe(
      state.outcome.evidence[0].conversationSourceId,
    );
    expect(importDeltas(harness)[0]).toMatchObject({ droppedEvidence: 1, droppedLabels: ["e2"] });
    expect(JSON.stringify(harness.writer.deltas)).not.toMatch(/\[(e1|e2|parent-src|url:[^\]]*)\]/);
  });

  it("U1: keeps the rewritten answer within the cap and drops a citation cut at the end", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness, ["example.com"]);
    harness.execution.finish(0, result("[e1]".repeat(1_100)));
    await settle();

    const state = await delegator.getResult(sessionId, runId);
    if (state.state !== "completed") throw new Error(`expected completed, got ${state.state}`);
    const alias = state.outcome.evidence[0].conversationEvidenceId;
    const whole = Math.floor(MAX_IMPORTED_ANSWER_CHARS / (alias.length + 2));
    expect(state.outcome.answerText).toBe(`[${alias}]`.repeat(whole));
    expect(importDeltas(harness)[0].droppedEvidence).toBe(0);
    expect(importDeltas(harness)[0]).not.toHaveProperty("droppedLabels");
  });

  it("U1: stores the number of dropped candidates and only the first twenty of their ids, cut to 200 characters", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness, ["example.com"]);
    const foreign = Array.from({ length: 25 }, (_, index) =>
      childEvidence(
        index === 0
          ? "https://other.org/page?token=SECRET#part"
          : index === 1
            ? "n?a=b#c"
            : index === 2
              ? "https://other.org/doc#frag?x=1"
              : index === 3
                ? "http://x/y?k=1"
                : index === 4
                  ? "url:ftp://x/a#f"
                  : `${String(index).padStart(2, "0")}${"d".repeat(250)}`,
        {
          source: { kind: "web", url: `https://other.org/${index}`, title: "O" },
        },
      ),
    );
    harness.execution.finish(0, result("[e1]", [childEvidence("e1"), ...foreign]));
    await settle();

    await delegator.getResult(sessionId, runId);

    const [stored] = importDeltas(harness);
    expect(stored.droppedEvidence).toBe(25);
    expect(stored.droppedLabels).toEqual([
      "https://other.org/page",
      "n?a=b#c",
      "https://other.org/doc",
      "http://x/y",
      "url:ftp://x/a",
      ...Array.from(
        { length: 15 },
        (_, index) => `${String(index + 5).padStart(2, "0")}${"d".repeat(198)}`,
      ),
    ]);
  });

  it("U1: resolves prior evidence into bounded redacted excerpts that a continue-partial run returns", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness, ["example.com"]);
    const text = `SECRET ${"x".repeat(3000)}`;
    harness.execution.finish(0, result("A [e1]", [childEvidence("e1", { text })]));
    await settle();
    const state = await delegator.getResult(sessionId, runId);
    if (state.state !== "completed") throw new Error("The first run did not complete.");
    const items = harness.bridge.priorEvidenceItems(
      state.outcome.evidence,
      (value) => value.replace("SECRET", "[redacted]"),
      { sessionId, runId, importId: state.outcome.importId },
    );
    const tasks: string[] = [];
    const adapter = new SubAgentExecutionAdapter({
      selectModel: () => ({
        model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
        modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
      }),
      createRunner: () => ({
        run: async (input) => {
          tasks.push(input.task);
          return { answerText: "Done", snapshot: { evidence: [], citations: [], provenance: [] } };
        },
      }),
      now: () => new Date(AT),
    });
    const [first] = harness.execution.requests;
    const run = await adapter.run({
      ...first!,
      priorContext: { ...first!.priorContext, continuesPartial: true, priorEvidenceItems: items },
    });

    expect(items.map((item) => [item.text.length, item.text.startsWith("[redacted]")])).toEqual([
      [1000, true],
    ]);
    expect(tasks[0]).toContain(items[0]!.text);
    expect(run.evidence).toEqual([
      expect.objectContaining({ id: state.outcome.evidence[0]!.conversationEvidenceId }),
    ]);
  });

  it("reports a page fetched or a note read after its search as the document read", async () => {
    const harness = importHarness();
    await launchWith(harness, ["example.com"]);
    const page = retrieved(
      "web:p",
      { ...webSource("https://example.com/p"), wasContentFetched: true },
      "Page body",
    );
    const note = retrieved("note:n", markdownSource("n.md"), "Note body");
    const adapter = new SubAgentExecutionAdapter({
      selectModel: () => ({
        model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
        modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
      }),
      createRunner: () => ({
        run: async () => ({
          answerText: "Done",
          snapshot: {
            evidence: [page, note],
            citations: [],
            provenance: [
              {
                evidenceId: page.id,
                calls: [
                  { callId: "c1", query: "q", tool: "search_web" as const },
                  { callId: "c2", tool: "fetch_web_page" as const },
                ],
              },
              {
                evidenceId: note.id,
                calls: [
                  { callId: "c3", query: "q", tool: "search_index" as const },
                  { callId: "c4", tool: "read_note" as const },
                ],
              },
            ],
          },
        }),
      }),
      now: () => new Date(AT),
    });

    const run = await adapter.run(harness.execution.requests[0]!);

    expect(run.evidence).toEqual([
      expect.objectContaining({ tool: "fetch_web_page" }),
      expect.objectContaining({ tool: "read_note" }),
    ]);
  });

  it("carries only Markdown citations within the import window that need an earlier excerpt", async () => {
    const freshUrl = "https://example.com/fresh";
    const sharedUrl = "https://example.com/shared";
    const oldUrl = "https://example.com/old";
    const pages = [freshUrl, sharedUrl].map((url, index) =>
      retrieved(`fresh-${index}`, { ...webSource(url), wasContentFetched: true }, "Fresh page"),
    );
    const longUrl = `https://example.com/${"x".repeat(200)}`;
    const priorEvidenceItems = [
      freshUrl,
      sharedUrl,
      oldUrl,
      longUrl,
      "https://example.com/fence",
      "https://example.com/inline",
      "https://example.com/after",
    ].map((url, index) => ({
      id: `subagent:import-${"a".repeat(32)}:${index + 1}`,
      source: { ...webSource(url), wasContentFetched: true },
      text: "Earlier excerpt",
      tool: "fetch_web_page" as const,
      collectedAt: AT,
    }));
    const adapter = new SubAgentExecutionAdapter({
      selectModel: () => ({
        model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
        modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
      }),
      createRunner: () => ({
        run: async () => ({
          answerText:
            `Fresh [url:${freshUrl}] [url:${sharedUrl}]. ` +
            `Earlier [${priorEvidenceItems[1].id}][${pages[1].id}] [url:${oldUrl}] [url:${longUrl}]. ` +
            "`[" +
            priorEvidenceItems[5].id +
            "]`\n\n```text\n[" +
            priorEvidenceItems[4].id +
            "]\n```\n" +
            "x".repeat(MAX_IMPORTED_ANSWER_CHARS) +
            `[${priorEvidenceItems[6].id}]`,
          snapshot: {
            evidence: pages,
            citations: [],
            provenance: pages.map(({ id }) => ({
              evidenceId: id,
              calls: [{ callId: id, tool: "fetch_web_page" }],
            })),
          },
        }),
      }),
      now: () => new Date(AT),
    });

    const request: SubAgentExecutionRequest = {
      sessionId: "s-1",
      runId: "r-1",
      attempt: 1,
      task: "Find fresh material",
      sourcePolicy: sourcePolicy(),
      resources: [],
      limits: { maxRounds: 1, maxResultChars: MAX_IMPORTED_ANSWER_CHARS, maxSearches: 1 },
      priorContext: {
        summary: null,
        previousResult: null,
        partialSummary: null,
        continuesPartial: false,
        priorEvidence: [],
        priorEvidenceItems,
      },
      signal: new AbortController().signal,
      observe: () => undefined,
      onObservation: () => undefined,
    };
    const output = await adapter.run(request);

    expect(output.evidence).toEqual([
      expect.objectContaining({ id: priorEvidenceItems[1].id, text: "Earlier excerpt" }),
      expect.objectContaining({ id: priorEvidenceItems[2].id, text: "Earlier excerpt" }),
      ...pages.map(({ id }) => expect.objectContaining({ id, text: "Fresh page" })),
    ]);
  });

  it("admits the newly read page for a URL citation ahead of carried or out-of-window citations", () => {
    const sharedUrl = "https://example.com/shared";
    const carried = `subagent:import-${"a".repeat(32)}:1`;
    const childPage = (id: string, url: string) =>
      childEvidence(id, {
        source: { kind: "web", url, title: "Page" },
        tool: "fetch_web_page",
      });
    const input = {
      chatId: "chat-1",
      sessionId: "s-1",
      runId: "r-1",
      generation: 1,
      attempt: 1,
      policy: sourcePolicy(),
      resources: [],
      webSourceCap: 1,
      incomplete: true,
      now: AT,
    };
    const evidence = [
      childPage(carried, sharedUrl),
      childPage("late", "https://example.com/late"),
      childPage("fresh", sharedUrl),
    ];
    const onlyUrl = planSubAgentImport({
      ...input,
      result: result(
        `Fresh [url:${sharedUrl}]. ${"x".repeat(MAX_IMPORTED_ANSWER_CHARS)} [late]`,
        evidence,
      ),
    }).prepared;
    expect(onlyUrl.items.map((item) => item.subAgentEvidenceId)).toEqual(["fresh"]);
    expect(onlyUrl.answerText).toMatch(`Fresh [${onlyUrl.items[0].conversationEvidenceId}].`);

    const explicitAlias = planSubAgentImport({
      ...input,
      result: result(`Earlier [${carried}]. Fresh [url:${sharedUrl}].`, evidence),
    }).prepared;
    expect(explicitAlias.items.map((item) => item.subAgentEvidenceId)).toEqual([carried]);
    expect(explicitAlias.answerText).toBe(
      `Earlier [${explicitAlias.items[0].conversationEvidenceId}]. Fresh [source unavailable].`,
    );
  });

  describe("fetched evidence text at the import limit", () => {
    const text = "a".repeat(MAX_IMPORTED_PAGE_CHARS - 1) + "b";

    function plan(fetchedText: string) {
      return planSubAgentImport({
        chatId: "chat-1",
        sessionId: "s-1",
        runId: "r-1",
        generation: 1,
        attempt: 1,
        policy: sourcePolicy(),
        resources: [],
        incomplete: false,
        now: AT,
        result: result("Answer [e1]", [
          childEvidence("e1", { text: fetchedText, tool: "fetch_web_page" }),
        ]),
      }).prepared;
    }

    it("keeps a page of exactly the evidence limit of the full set whole", () => {
      const prepared = plan(text);

      const [item] = prepared.items;
      const stored = toValidatedJson(item);
      if (stored === undefined) throw new Error("Expected a stored import item.");
      const read = readSubAgentImportItems(
        [stored],
        subAgentAliasPrefix(prepared.importId),
        (url) => url,
      );

      expect(text).toHaveLength(32_000);
      expect(prepared.items).toHaveLength(1);
      expect(item.chunk.text).toBe(text);
      expect(read?.[0]?.chunk.text).toBe(text);
    });

    it("trims oversized child evidence and keeps its citation while refusing oversized stored text", () => {
      const oversizedText = text + "c";
      const prepared = plan(oversizedText);
      const [item] = prepared.items;

      expect(prepared.items).toHaveLength(1);
      expect(item.chunk.text).toBe(text);
      const note = childEvidence("e2", {
        source: { kind: "markdown", path: "Notes/A.md", title: "A" },
        tool: "read_note",
        text: oversizedText,
      });
      expect(parseSubAgentChildEvidence(note, (url) => url)?.text).toHaveLength(PAGE_INLINE_CHARS);
      expect(prepared.answerText).toBe(`Answer [${item.conversationEvidenceId}]`);
      expect(prepared.importId).toBe(plan(text).importId);

      const stored = toValidatedJson({ ...item, chunk: { ...item.chunk, text: oversizedText } });
      if (stored === undefined) throw new Error("Expected a stored import item.");
      expect(
        readSubAgentImportItems([stored], subAgentAliasPrefix(prepared.importId), (url) => url),
      ).toBeNull();
    });
  });

  it("checkpoints only safe source ids and declared tally fields with redacted reasons", async () => {
    const harness = importHarness({ redact: redactSensitiveText });
    const { delegator, sessionId, runId } = await launchWith(harness);
    const tally = {
      sourceId: "brave",
      queried: 0,
      empty: 0,
      failed: 1,
      skipped: 0,
      results: 0,
      lastFailure: `Blocked: {"apiKey":"fake-private ${"x".repeat(130)}"}`,
    };
    const adapter = new SubAgentExecutionAdapter({
      selectModel: () => ({
        model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
        modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
      }),
      createRunner: () => ({
        run: async () => ({
          answerText: "Done",
          snapshot: { evidence: [], citations: [], provenance: [] },
          telemetry: {
            toolCalls: 1,
            searchCalls: 1,
            webSources: [
              { ...tally, rawError: { apiKey: "fake-extra" } },
              { ...tally, sourceId: "provider?apiKey=fake-source" },
            ],
          } as never,
        }),
      }),
      now: () => new Date(AT),
    });
    const execution = await adapter.run(harness.execution.requests[0]!);
    harness.execution.finish(0, { ...execution, evidence: [childEvidence("e1")] });
    await settle();

    const result = await delegator.getResult(sessionId, runId);

    expect(result.state).toBe("completed");
    if (result.state !== "completed") return;
    expect(result.outcome.run.usage.webSources).toEqual([
      { ...tally, lastFailure: 'Blocked: {"apiKey":"[redacted]"}' },
    ]);
    const checkpoint = JSON.stringify(harness.writer.deltas);
    expect(checkpoint).toContain('"webSources"');
    expect(checkpoint).not.toMatch(/fake-(private|extra|source)/);
  });

  it("reports the search calls and per-tool counts the runner measured in the run usage", async () => {
    const harness = importHarness();
    await launchWith(harness, ["example.com"]);
    const adapter = new SubAgentExecutionAdapter({
      selectModel: () => ({
        model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
        modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
      }),
      createRunner: () => ({
        run: async () => ({
          answerText: "Done",
          snapshot: { evidence: [], citations: [], provenance: [] },
          telemetry: {
            toolCalls: 4,
            searchCalls: 2,
            toolCounts: { search_web: 2, find_in_pages: 2 },
          } as never,
        }),
      }),
      now: () => new Date(AT),
    });

    const run = await adapter.run(harness.execution.requests[0]!);

    expect(run.usage).toMatchObject({
      toolCalls: 4,
      searchCalls: 2,
      toolCounts: { search_web: 2, find_in_pages: 2 },
    });
  });

  it("U2: replays a prepare with the same importId and registers its source once", async () => {
    const input = {
      chatId: "chat-1",
      sessionId: "session-1",
      runId: "run-1",
      generation: 1,
      attempt: 1,
      policy: sourcePolicy(),
      resources: [],
      incomplete: false,
      now: AT,
    };
    const first = planSubAgentImport({
      ...input,
      result: result("[e1][e2]", [childEvidence("e1"), childEvidence("e2")]),
    });
    const replay = planSubAgentImport({
      ...input,
      incomplete: true,
      result: result("[e1][e2]", [childEvidence("e2"), childEvidence("e1")], true),
    });
    const chat = new FakeChatRegistry();
    const bridge = new ChatSubAgentEvidenceBridge(
      chat.context(() => ({ isCurrent: () => true, committed: () => null })),
    );
    const request = (prepared: SubAgentPreparedImport) => ({
      sessionId: "session-1",
      runId: "run-1",
      result: executionResult(),
      prepared,
    });

    const registered = await bridge.commit(request(first.prepared));
    const again = await bridge.commit(request(replay.prepared));

    expect(replay.prepared.importId).toBe(first.prepared.importId);
    expect(replay.prepared.generation).toBe(1);
    expect(replay.prepared.answerText).toBe(first.prepared.answerText);
    expect(chat.registry.sources).toHaveLength(2);
    expect(again.outcome.evidence.map((alias) => alias.conversationRevisionId)).toEqual(
      registered.outcome.evidence.map((alias) => alias.conversationRevisionId),
    );
    for (const currentChecks of [2, 3]) {
      const fenced = new FakeChatRegistry();
      let checks = 0;
      const late = new ChatSubAgentEvidenceBridge(
        fenced.context(() => ({
          isCurrent: () => (checks += 1) <= currentChecks,
          committed: () => null,
        })),
      );
      await expect(late.commit(request(first.prepared))).rejects.toMatchObject({
        code: "import-failed",
      });
      expect(fenced.attempts).toBe(currentChecks - 2);
      expect(fenced.registry.sources).toHaveLength(2);
    }
  });

  it("U3: a tombstone wins over a late registry save, the commit marker and repair", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness);
    const release = harness.chat.holdNext();
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();

    const parts = managerParts(harness.manager);
    const pending = parts.store.state!.imports.at(-1)!;
    const live = parts.imports.isCurrent(pending as never);
    forgeImport(harness, (entry) => ({ ...entry, chatId: "chat-2" }));
    const foreign = parts.imports.isCurrent(pending as never);
    forgeImport(harness, (entry) => ({
      ...entry,
      chatId: "chat-1",
      state: "tombstoned",
      tombstoneReason: "stopped",
    }));
    release();
    await settle();
    const state = await delegator.getResult(sessionId, runId);
    await epoch(harness, 2).getResult(sessionId, runId);
    await settle();

    expect(state).toMatchObject({ state: "failed", error: { code: "import-failed" } });
    expect(importDeltas(harness).some((fields) => fields.state === "committed")).toBe(false);
    expect(harness.chat.attempts).toBe(1);
    expect([live, foreign]).toEqual([true, false]);
    await expect(
      harness.bridge.resolve({ importId: "x", run: { subAgentRunId: runId } } as never),
    ).rejects.toMatchObject({ code: "import-failed" });
  });

  it("U4: keeps generations monotonic and archives an unsafe successor", async () => {
    const harness = importHarness();
    const { delegator, sessionId } = await launchWith(harness);
    harness.execution.finish(0, result("First [e1]"));
    await settle();
    const followUp = await delegator.continue(
      sessionId,
      { type: "follow-up", task: "More" },
      "s-2",
    );
    harness.chat.failNext(new Error("disk full"));
    harness.execution.finish(1, result("Second [e1]"));
    await settle();
    await delegator.continue(
      sessionId,
      { type: "continue-partial", task: "Finish", fromRunId: followUp.runId },
      "s-3",
    );
    harness.execution.finish(2, result("Third [e1]"));
    await settle();
    const unsafe = importHarness();
    const launched = await launchWith(unsafe);
    const { store } = managerParts(unsafe.manager);
    const record = store.record(launched.sessionId)!;
    store.putRecord({
      ...record,
      session: { ...record.session, lastImportGeneration: Number.MAX_SAFE_INTEGER },
    });
    unsafe.execution.finish(0, result("Answer [e1]"));
    await settle();
    const corrupt = await launched.delegator.getResult(launched.sessionId, launched.runId);
    const exhaustedRecord = applyAll(readySubAgentRecord(), runToImport("run-1").slice(0, 2));
    const rejected = applySubAgentTransition(
      {
        ...exhaustedRecord,
        session: { ...exhaustedRecord.session, lastImportGeneration: Number.MAX_SAFE_INTEGER },
      },
      runToImport("run-1")[2],
    );
    const final = await delegator.getResult(sessionId, harness.execution.requests[2].runId);

    const generations = (state: string) =>
      importDeltas(harness)
        .filter((fields) => fields.state === state)
        .map((fields) => fields.generation);
    expect(generations("committed")).toEqual([1, 3]);
    expect(
      new Set(
        importDeltas(harness)
          .filter((fields) => fields.state === "prepared")
          .map((fields) => fields.importId),
      ).size,
    ).toBe(3);
    expect(final.state === "completed" && final.outcome.evidence[0].incomplete).toBe(true);
    expect(corrupt).toMatchObject({
      state: "interrupted",
      error: {
        code: "checkpoint-corrupt",
        message: "Сохранённое состояние дочерних агентов повреждено.",
      },
    });
    expect(rejected).toMatchObject({ ok: false, error: { code: "checkpoint-corrupt" } });
  });

  it("imports a result whose chat save takes many seconds", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness);
    const saved = harness.chat.holdNext();
    await runPastDeadline(20_000, async () => {
      harness.execution.finish(0, result("Answer [e1]"));
    });
    saved();
    await settle();

    expect((await delegator.getResult(sessionId, runId)).state).toBe("completed");
  });

  it("U5: repairs a failed import once per new epoch without re-running the child", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness);
    const release = harness.chat.holdNext();
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();
    harness.writer.failNext(new Error("disk full"));
    release();
    await settle();

    const failed = await delegator.getResult(sessionId, runId);
    const followUp = await delegator
      .continue(sessionId, { type: "follow-up", task: "More" }, "s-2")
      .catch((error: { code: string }) => error.code);
    await delegator.getResult(sessionId, runId);
    await settle();
    const attemptsInFailedEpoch = harness.chat.attempts;
    const hung = harness.chat.holdNext();
    const second = epoch(harness, 2);
    await runPastDeadline(IMPORT_TIMEOUT_MS + 1, () => second.getResult(sessionId, runId));
    hung();
    await settle();
    const afterTimeout = await second.getResult(sessionId, runId);
    const third = epoch(harness, 6);
    await third.getResult(sessionId, runId);
    await settle();
    const repaired = await third.getResult(sessionId, runId);

    expect(failed).toMatchObject({ state: "failed", error: { code: "import-failed" } });
    expect(JSON.stringify(failed)).not.toContain("Answer");
    expect(followUp).toBe("invalid-state");
    expect(attemptsInFailedEpoch).toBe(1);
    expect(afterTimeout.state).toBe("failed");
    expect(harness.chat.attempts).toBe(3);
    expect(repaired.state).toBe("completed");
    expect(repaired.resultRevision).toBeGreaterThan(failed.resultRevision);
    expect(harness.chat.registry.sources).toHaveLength(1);
    expect(harness.execution.requests).toHaveLength(1);
  });

  it("U5: repairs a committed import whose alias was lost, once per epoch", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness);
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();
    const healthy = await delegator.getResult(sessionId, runId);
    await settle();
    const lose = () => (harness.chat.registry = { sources: [] });
    const deltasBeforeNoOp = harness.writer.deltas.length;
    const flushesBeforeNoOp = harness.writer.flushes;
    const noOp = await epoch(harness, 2).getResult(sessionId, runId);
    await settle();
    const afterNoOp = await harness.delegator("grant-1", 2).getResult(sessionId, runId);
    const deltasAfterNoOp = harness.writer.deltas.length;
    const flushesAfterNoOp = harness.writer.flushes;

    lose();
    harness.chat.failNext(new Error("disk full"));
    const second = epoch(harness, 5);
    await second.getResult(sessionId, runId);
    await settle();
    const broken = await second.getResult(sessionId, runId);
    await settle();
    const attemptsInSecondEpoch = harness.chat.attempts;
    const third = epoch(harness, 3);
    await third.getResult(sessionId, runId);
    await settle();
    const restored = await third.getResult(sessionId, runId);
    lose();
    forgeImport(harness, (entry) => ({ ...entry, state: "tombstoned" }));
    await epoch(harness, 7).getResult(sessionId, runId);
    await settle();

    expect(noOp.resultRevision).toBe(healthy.resultRevision);
    expect(afterNoOp.resultRevision).toBe(healthy.resultRevision);
    expect(deltasAfterNoOp).toBe(deltasBeforeNoOp);
    expect(flushesAfterNoOp).toBe(flushesBeforeNoOp);
    expect(broken).toMatchObject({ state: "failed", error: { code: "import-failed" } });
    expect(broken.resultRevision).toBe(healthy.resultRevision + 1);
    expect(restored.resultRevision).toBe(healthy.resultRevision + 2);
    expect(attemptsInSecondEpoch).toBe(2);
    expect(restored.state).toBe("completed");
    expect(harness.chat.attempts).toBe(3);
    expect(harness.chat.registry.sources).toHaveLength(0);
  });

  it("U6: an old epoch is fenced while a new epoch retrieves the same imported result", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness);
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();
    const before = await delegator.getResult(sessionId, runId);

    harness.probes.epoch = 2;
    const old = await delegator
      .getResult(sessionId, runId)
      .catch((error: { code: string }) => error.code);
    const renewed = await harness.delegator("grant-1", 2).getResult(sessionId, runId);

    const resolved = renewed.state === "completed" ? renewed.outcome : null;
    const evidence = await harness.bridge.resolve(resolved!);
    await harness.manager.closeAll("parent-1", "failed");

    expect(old).toBe("fenced-delivery");
    expect(renewed).toEqual(before);
    expect(evidence.evidence.map((chunk) => chunk.id)).toEqual([
      resolved!.evidence[0].conversationEvidenceId,
    ]);
    await expect(harness.bridge.resolve(resolved!)).rejects.toMatchObject({
      code: "import-failed",
    });
  });

  it("U7: closing the parent during a registry save fences without deadlock or outcome", async () => {
    const harness = importHarness();
    await launchWith(harness);
    const release = harness.chat.holdNext();
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();

    const closed = await harness.manager.closeAll("parent-1", "failed");
    release();
    await settle();

    expect(closed.durable).toBe(true);
    expect(importDeltas(harness).at(-1)).toMatchObject({
      state: "tombstoned",
      tombstoneReason: "parent-terminal",
    });
    expect(importDeltas(harness).some((fields) => fields.state === "committed")).toBe(false);
    expect(harness.chat.attempts).toBe(1);
  });

  it("U8: imports only allowed hosts, search provenance and ten web sources, cited ones first", async () => {
    const harness = importHarness();
    const { delegator, sessionId, runId } = await launchWith(harness, ["example.com"]);
    const web = Array.from({ length: 11 }, (_, index) => childEvidence(`w${index}`));
    harness.execution.finish(
      0,
      result("[w0] [w10] [bad] [far] [n1] [n2] [n3]", [
        ...web,
        childEvidence("bad", { tool: "read_note" }),
        childEvidence("far", { source: { kind: "web", url: "https://evil.org/", title: "E" } }),
        childEvidence("n1", {
          source: { kind: "markdown", path: "Research/A.md", title: "A" },
          tool: "search_index",
        }),
        childEvidence("n2", {
          source: { kind: "markdown", path: "Private/B.md", title: "B" },
          tool: "search_index",
        }),
        childEvidence("n3", {
          source: { kind: "markdown", path: "Research/..\\Private.md", title: "C" },
          tool: "search_index",
        }),
      ]),
    );
    await settle();

    const state = await delegator.getResult(sessionId, runId);

    expect(state.state).toBe("completed");
    if (state.state !== "completed") return;
    const imported = state.outcome.evidence.map((alias) => alias.subAgentEvidenceId);
    expect(imported).toHaveLength(11);
    expect(imported).toContain("n1");
    expect(imported).toContain("w10");
    expect(imported).not.toContain("w9");
    expect(state.outcome.answerText.match(/source unavailable/g)).toHaveLength(4);
  });

  it("admits cited research sources and opened pages ahead of unread hits at the fifty-item cap", async () => {
    const redact = vi.fn((text: string, key?: string) =>
      text === "https://example.com/redirected-by-redactor"
        ? "https://other.test/after-redaction"
        : redactSensitiveText(text, key),
    );
    const harness = importHarness({ budget: new FakeBudgetOwner(), redact });
    harness.grants.set("scope-1", scopedGrant(harness.binding));
    const delegator = harness.delegator("scope-1");
    const { sessionId, runId } = await launchWith(harness, ["example.com"], delegator);
    await settle();
    const unread = Array.from({ length: 50 }, (_, index) => childEvidence(`w${index}`));
    const openedIds = ["opened-1", "opened-2"];
    const opened = openedIds.map((id) => childEvidence(id, { tool: "fetch_web_page" }));
    const cited = Array.from({ length: 11 }, (_, index) => `[w${39 + index}]`).join(" ");
    harness.execution.finish(0, {
      ...result(cited, [...unread, ...opened]),
      unreadWebEvidence: {
        count: 50,
        urls: [
          "https://EXAMPLE.com:443/transient?api_key=fake-child-key#fragment",
          "https://fake-user:fake-password@example.com/disallowed-userinfo",
          "https://other.test/not-in-scope",
          "https://example.com/redirected-by-redactor",
          "https://example.com/" + "x".repeat(500),
        ],
      },
    });
    await settle();

    const state = await delegator.getResult(sessionId, runId);

    expect(state.state).toBe("completed");
    if (state.state !== "completed") return;
    expect(
      new Set(state.outcome.evidence.map(({ subAgentEvidenceId }) => subAgentEvidenceId)),
    ).toEqual(
      new Set([
        ...Array.from({ length: 37 }, (_, index) => `w${index}`),
        ...Array.from({ length: 11 }, (_, index) => `w${39 + index}`),
        ...openedIds,
      ]),
    );
    expect(state.outcome.answerText).not.toContain("[source unavailable]");
    expect(state.outcome.unreadWebEvidence).toEqual({
      count: 50,
      urls: ["https://example.com/transient?api_key=%5Bredacted%5D"],
    });
    expect(redact).not.toHaveBeenCalledWith(
      "https://fake-user:fake-password@example.com/disallowed-userinfo",
      "url",
    );
    expect(redact).not.toHaveBeenCalledWith("https://other.test/not-in-scope", "url");
    expect(redact).toHaveBeenCalledWith("https://example.com/redirected-by-redactor", "url");
    expect(JSON.stringify(importDeltas(harness))).not.toContain("transient");
  });

  it("U8: an admitted element without an alias fails the import with its message", async () => {
    const harness = managerHarness();
    const { session, receipt } = await launchChild(harness.delegator(), "a");
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();

    const state = await harness.delegator().getResult(session.subAgentSessionId, receipt.runId);

    expect(state).toMatchObject({
      state: "failed",
      error: {
        code: "import-failed",
        message: "Не удалось импортировать результат дочернего агента.",
      },
    });
  });

  it("U8: a forged prepared record is never repaired", async () => {
    const harness = importHarness();
    const { sessionId, runId } = await launchWith(harness);
    harness.chat.failNext(new Error("disk full"));
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();
    type Item = { chunk: { source: object } & Record<string, unknown> } & Record<string, unknown>;
    const forgeries: ((item: Item) => object)[] = [
      (item) => ({
        ...item,
        chunk: { ...item.chunk, source: { ...item.chunk.source, url: "javascript:alert(1)" } },
      }),
      (item) => ({
        ...item,
        chunk: { ...item.chunk, source: { ...item.chunk.source, title: "t".repeat(2_000_000) } },
      }),
      (item) => ({ ...item, calls: [{ callId: "c", tool: "write_note" }] }),
      (item) => ({ ...item, attempt: 1.5 }),
      (item) => ({
        ...item,
        chunk: { ...item.chunk, text: "Forged text", contentHash: sha256Hex("Forged text") },
      }),
      (item) => ({
        ...item,
        conversationEvidenceId: "subagent:import-other:1",
        chunk: { ...item.chunk, id: "subagent:import-other:1" },
      }),
    ];

    const { store } = managerParts(harness.manager);
    const original = store.state!.imports.at(-1)!.evidence[0] as unknown as Item;
    for (const [index, forge] of forgeries.entries()) {
      forgeImport(harness, (entry) => ({ ...entry, evidence: [forge(original) as never] }));
      await epoch(harness, index + 2).getResult(sessionId, runId);
      await settle();
    }

    expect(harness.chat.attempts).toBe(1);
  });

  it("U8: a reloaded committed import whose evidence fails its digest reads as import-failed", async () => {
    const harness = importHarness();
    const { sessionId, runId } = await launchWith(harness);
    harness.execution.finish(0, result("Answer [e1]"));
    await settle();
    const saved = managerParts(harness.manager).store.state!;
    const committed = saved.imports.at(-1)!;
    const item = committed.evidence[0] as unknown as { chunk: Record<string, unknown> };
    const tampered = {
      ...committed,
      evidence: [
        { ...item, chunk: { ...item.chunk, text: "Forged", contentHash: sha256Hex("Forged") } },
      ] as never,
    };
    const reloaded = importHarness({
      load: async () => subAgentSection([...saved.records], { imports: [tampered] }),
    });

    const state = await reloaded.delegator().getResult(sessionId, runId);

    expect(committed.state).toBe("committed");
    expect(state).toMatchObject({ state: "failed", error: { code: "import-failed" } });
  });

  it("U9: startup tombstones the pending import generation and cleanup keeps cited artifacts", () => {
    const record = applyAll(readySubAgentRecord(), runToImport("run-1"));
    const pending: SubAgentImportRecord = {
      state: "prepared",
      importId: "import-a",
      chatId: "chat-1",
      sessionId: "session-1",
      runId: "run-1",
      evidenceDigest: "digest",
      generation: 1,
      evidence: [],
      aliases: [],
      answerText: "",
      createdAt: AT,
    };
    const stale = {
      ...pending,
      importId: "import-stale",
      generation: record.session.pendingImportGeneration! - 1,
    };
    const recovered = recoverSubAgentState(
      subAgentSection([record], {
        imports: [{ ...pending, generation: record.session.pendingImportGeneration! }, stale],
      }),
      AT,
    );
    const chunk = (id: string) => ({
      id,
      source: { id, kind: "markdown" as const, title: id, path: "Research/A.md", headingPath: [] },
      text: id,
      contentHash: id,
      score: 1,
    });
    const revision = (id: string, chunks: string[], cited: boolean, status = "active") => ({
      id,
      contentHash: id,
      capturedAt: AT,
      chunks: chunks.map(chunk),
      status: status as "active",
      usages: cited ? [{ messageId: "m1", citationOffsets: [0] }] : [],
    });
    const registry: ConversationSourceRegistry = {
      sources: [
        {
          id: "source-1",
          identity: { kind: "markdown", canonicalKey: "Research/A.md" },
          title: "A",
          revisions: [
            revision("source-1:revision-1", ["subagent:import-a:1"], true, "superseded"),
            revision("source-1:revision-2", ["subagent:import-a:2", "parent-chunk"], false),
          ],
        },
        {
          id: "source-2",
          identity: { kind: "markdown", canonicalKey: "Research/B.md" },
          title: "B",
          revisions: [revision("source-2:revision-1", ["subagent:import-a:3"], false)],
        },
      ],
    };

    const cleaned = removeOrphanSubAgentAliases(registry, recovered);

    expect(recovered.imports[0]).toMatchObject({
      state: "tombstoned",
      tombstoneReason: "crash-recovery",
    });
    expect(recovered.imports[1]).toBe(stale);
    expect(cleaned.sources.map((source) => source.id)).toEqual(["source-1"]);
    expect(cleaned.sources[0].revisions.map((entry) => entry.chunks.map((c) => c.id))).toEqual([
      ["subagent:import-a:1"],
      ["parent-chunk"],
    ]);
    expect(removeOrphanSubAgentAliases(registry, subAgentSection([record]))).toBe(registry);
  });

  it("U10: rewrites newline-free bracket floods in bounded work", () => {
    for (const unit of ["[", "[a", "[a]("]) {
      const text = unit.repeat(8_000);
      expect(rewriteSubAgentCitations(text, new Map(), new Set())).toBe(text);
    }
  });

  describe("MCP evidence", () => {
    const json = (value: object) => toValidatedJson(value) as Record<string, ValidatedJsonValue>;
    const mcp = (id: string, overrides: Record<string, ValidatedJsonValue> = {}) =>
      childEvidence(id, { source: json(mcpWebSource()), tool: "mcp", ...overrides });
    const parse = (value: ValidatedJsonValue) => parseSubAgentChildEvidence(value, normalizeWebUrl);

    it("keeps the origin and the MCP read tool of a source through the import and the read of the stored item", () => {
      const { prepared } = planSubAgentImport({
        chatId: "chat-1",
        sessionId: "s-1",
        runId: "r-1",
        generation: 1,
        attempt: 1,
        policy: sourcePolicy(),
        resources: [],
        incomplete: false,
        now: AT,
        result: result("Answer [e1]", [mcp("e1")]),
      });

      const [item] = readSubAgentImportItems(
        [json(prepared.items[0]!)],
        subAgentAliasPrefix(prepared.importId),
        normalizeWebUrl,
      )!;

      expect(item!.chunk.source).toMatchObject({
        url: mcpWebSource().url,
        wasContentFetched: true,
        mcp: { serverId: "mcp-7f3a", serverName: "CRM", tool: "get_client" },
      });
      expect(item!.calls.map((call) => call.tool)).toEqual(["mcp"]);
      expect(prepared.answerText).toBe(`Answer [${item!.conversationEvidenceId}]`);
    });

    it("hands an earlier MCP source to a continued run as an MCP-read excerpt in a frame the request log withholds", async () => {
      const harness = importHarness();
      const { delegator, sessionId, runId } = await launchWith(harness);
      harness.execution.finish(0, result("A [e1]", [mcp("e1", { text: "PRIVATE plan" })]));
      await settle();
      const state = await delegator.getResult(sessionId, runId);
      if (state.state !== "completed") throw new Error("The run did not complete.");
      const items = harness.bridge.priorEvidenceItems(state.outcome.evidence, (value) => value, {
        sessionId,
        runId,
        importId: state.outcome.importId,
      });
      const tasks: string[] = [];
      const adapter = new SubAgentExecutionAdapter({
        selectModel: () => ({
          model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
          modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
        }),
        createRunner: () => ({
          run: async (input) => {
            tasks.push(input.task);
            return {
              answerText: "Done",
              snapshot: { evidence: [], citations: [], provenance: [] },
            };
          },
        }),
        now: () => new Date(AT),
      });
      const [first] = harness.execution.requests;

      await adapter.run({
        ...first!,
        priorContext: { ...first!.priorContext, continuesPartial: true, priorEvidenceItems: items },
      });

      expect(items.map((item) => item.tool)).toEqual(["mcp"]);
      expect(tasks[0]).toContain("PRIVATE plan");
      expect(withholdMcpText(tasks[0]!)).not.toContain("PRIVATE");
      expect(withholdMcpText(tasks[0]!)).toContain("[MCP source text withheld]");
    });

    it("refuses an MCP address under another tool, another address or origin under the MCP tool and the MCP tool on a note, and drops the origin of other tools", () => {
      const source = json(mcpWebSource());

      expect(
        parse(mcp("e1", { source: { ...source, title: "t".repeat(301) } }))?.source.title,
      ).toHaveLength(300);
      expect(
        parse(
          childEvidence("e3", {
            source: { ...json(webSource("https://example.com/p")), title: "t".repeat(301) },
          }),
        ),
      ).toBeNull();
      expect(parse(mcp("e1", { tool: "fetch_web_page" }))).toBeNull();
      expect(parse(mcp("e1", { source: { ...source, mcp: null } }))).toBeNull();
      expect(parse(mcp("e1", { source: { ...source, mcp: { serverId: 1 } } }))).toBeNull();
      expect(parse(mcp("e1", { source: { ...source, url: "https://example.com/p" } }))).toBeNull();
      expect(parse(mcp("e1", { source: { ...source, url: 7 } }))).toBeNull();
      expect(
        parse(mcp("e1", { source: { kind: "markdown", path: "Notes/A.md", title: "A" } })),
      ).toBeNull();
      expect(
        parse(
          childEvidence("e2", {
            source: { ...json(webSource("https://example.com/p")), mcp: source.mcp! },
          }),
        )?.source,
      ).not.toHaveProperty("mcp");
    });

    it("admits MCP evidence beside the web cap up to ten sources and never when the branch restricts hosts", () => {
      const sources = Array.from({ length: 11 }, (_, index) =>
        parse(mcp(`m${index}`, { source: json(mcpWebSource({ serverId: `s${index}` })) }))!,
      );
      const web = Array.from({ length: 11 }, (_, index) => parse(childEvidence(`w${index}`))!);
      const admit = (hosts: string[]) =>
        admitSubAgentEvidence([...web, ...sources], hosts, sourcePolicy()).admitted.map(
          ({ id }) => id[0],
        );

      const note = { ...web[0]!, tool: "mcp" as const, source: markdownSource("Notes/A.md") };
      expect(
        admitSubAgentEvidence([note], [], sourcePolicy({ indexScope: "all-allowed" })).admitted,
      ).toEqual([]);

      const open = admit([]);
      const restricted = admit(["example.com"]);

      expect(open.filter((kind) => kind === "m")).toHaveLength(10);
      expect(open.filter((kind) => kind === "w")).toHaveLength(10);
      expect(restricted.filter((kind) => kind === "m")).toHaveLength(0);
      expect(restricted.filter((kind) => kind === "w")).toHaveLength(10);
    });
  });
});
