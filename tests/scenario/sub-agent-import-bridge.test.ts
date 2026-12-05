import { describe, expect, it, vi } from "vitest";

import { ResearchEvidenceRegistry } from "@adapters/research-tools/ResearchEvidenceRegistry";
import { ChatStorageError } from "@application/ports";
import { SubAgentExecutionAdapter } from "@application/use-cases/sub-agent";
import {
  recordConversationCitationUsages,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { settle } from "../support/async";
import { chatInput, ScriptedChatRepository } from "../support/chatDocuments";
import { markdownSource, retrieved, webSource } from "../support/factories";
import { scriptedModelRounds } from "../support/researchFakes";
import {
  AT,
  childEvidence,
  executionResult,
  FakeBudgetOwner,
  importHarness,
  launchChild,
  scopedGrant,
  managerParts,
} from "../support/subAgentSessions";

describe("chat evidence bridge over the chat repository", () => {
  it("imports follow-up citations of historical and fresh excerpts into separate revisions", async () => {
    const repository = new ScriptedChatRepository();
    const harness = importHarness({
      save: (sourceRegistry) =>
        repository.commitChatDocument({ chatId: "chat-1", chat: chatInput({ sourceRegistry }) }),
    });
    const delegator = harness.delegator();
    const { session, receipt } = await launchChild(delegator, "research");
    const id = session.subAgentSessionId;
    harness.execution.finish(0, {
      ...executionResult("Findings [kept] [unused]."),
      evidence: [
        childEvidence("kept", { tool: "fetch_web_page" }),
        childEvidence("unused"),
        childEvidence("mismatched"),
      ],
    });
    await settle();
    const first = await delegator.getResult(id, receipt.runId);
    if (first.state !== "completed") throw new Error("The first run did not complete.");
    const prior = first.outcome.evidence.find((entry) => entry.subAgentEvidenceId === "kept")!;
    const oldAlias = prior.conversationEvidenceId;
    const privateChunk = retrieved(
      "private-parent-chunk",
      markdownSource("Private/private.md"),
      "Private parent text",
    );
    const registered = registerConversationEvidence(harness.chat.registry, [privateChunk], AT);
    harness.chat.registry = registered.registry;
    const privateSource = harness.chat.registry.sources.at(-1)!;
    const { store } = managerParts(harness.manager);
    const entry = store.state!.imports.at(-1)!;
    store.putImport({
      ...entry,
      aliases: entry.aliases.map((alias) =>
        alias.subAgentEvidenceId === "mismatched"
          ? {
              ...alias,
              conversationEvidenceId: privateChunk.id,
              conversationSourceId: privateSource.id,
              conversationRevisionId: privateSource.revisions[0].id,
            }
          : alias,
      ),
    });
    const url = "https://example.com/kept";
    const followUp = await delegator.continue(
      id,
      { type: "follow-up", task: "More" },
      "submit-more",
    );
    const request = harness.execution.requests[1];
    let answerText = `Earlier [${oldAlias}]. Fresh [url:${url}]. [foreign-id]`;
    let ownEvidence = [
      retrieved(
        "refreshed-page",
        { ...webSource(url), wasContentFetched: true },
        "Fresh page body",
      ),
      ...Array.from({ length: 9 }, (_, index) =>
        retrieved(`page-${index}`, webSource(`https://example.com/${index}`), "Page"),
      ),
      ...Array.from({ length: 41 }, (_, index) =>
        retrieved(`note-${index}`, markdownSource(`Research/${index}.md`), "Note"),
      ),
    ];
    const adapter = new SubAgentExecutionAdapter({
      selectModel: () => ({
        model: { profileId: "p", providerId: "openai", modelId: "m", label: "M" },
        modelRound: scriptedModelRounds(() => ({ items: [], stopReason: "complete" })),
      }),
      createRunner: () => ({
        run: async () => ({
          answerText,
          snapshot: {
            evidence: ownEvidence,
            citations: [],
            provenance: ownEvidence.map(({ id, source }) => ({
              evidenceId: id,
              calls: [
                {
                  callId: id,
                  tool:
                    id === "refreshed-page"
                      ? "fetch_web_page"
                      : source.kind === "web"
                        ? "search_web"
                        : "search_index",
                },
              ],
            })),
          },
        }),
      }),
      now: () => new Date(AT),
    });
    const previousImport = request.priorContext.priorImport;
    expect(previousImport).toEqual({ runId: receipt.runId, importId: first.outcome.importId });
    const priorEvidenceItems = harness.bridge.priorEvidenceItems(
      request.priorContext.priorEvidence,
      (text) => text,
      { ...previousImport!, sessionId: request.sessionId },
    );
    const unused = first.outcome.evidence.find((entry) => entry.subAgentEvidenceId === "unused")!;
    expect(priorEvidenceItems.map(({ id }) => id)).toEqual([
      oldAlias,
      unused.conversationEvidenceId,
    ]);
    harness.execution.finish(
      1,
      await adapter.run({
        ...request,
        priorContext: {
          ...request.priorContext,
          priorEvidenceItems,
        },
      }),
    );
    await settle();

    const next = await delegator.getResult(id, followUp.runId);
    if (next.state !== "completed") throw new Error("The follow-up did not complete.");
    expect(next.outcome.evidence).toHaveLength(50);
    const carried = next.outcome.evidence.filter((entry) =>
      entry.subAgentEvidenceId.startsWith("subagent:"),
    );
    expect(carried).toEqual([
      expect.objectContaining({
        subAgentEvidenceId: oldAlias,
        conversationSourceId: prior.conversationSourceId,
      }),
    ]);
    const newAlias = carried[0].conversationEvidenceId;
    expect(newAlias).not.toBe(oldAlias);
    const fresh = next.outcome.evidence.find(
      (item) => item.subAgentEvidenceId === "refreshed-page",
    )!;
    expect(fresh.conversationSourceId).toBe(prior.conversationSourceId);
    expect(fresh.conversationRevisionId).not.toBe(carried[0].conversationRevisionId);
    expect(next.outcome.answerText).toBe(
      `Earlier [${newAlias}]. Fresh [${fresh.conversationEvidenceId}]. [source unavailable]`,
    );
    expect(repository.commits).toHaveLength(2);
    const saved = repository.commits
      .at(-1)!
      .chat!.sourceRegistry!.sources.find((source) => source.id === prior.conversationSourceId)!;
    const textsOf = (id: string) =>
      saved.revisions.find((revision) => revision.id === id)!.chunks.map((chunk) => chunk.text);
    expect(textsOf(carried[0].conversationRevisionId)).toContain("Text of kept");
    expect(textsOf(carried[0].conversationRevisionId)).not.toContain("Fresh page body");
    expect(textsOf(fresh.conversationRevisionId)).toEqual(["Fresh page body"]);
    const resolved = await harness.bridge.resolve(next.outcome);
    const pages = resolved.evidence.filter(({ source }) => source.kind === "web");
    expect(pages).toHaveLength(10);
    expect(pages).toContainEqual(
      expect.objectContaining({
        id: newAlias,
        source: expect.objectContaining({ url: "https://example.com/kept" }),
      }),
    );

    const repeat = await delegator.continue(
      id,
      { type: "follow-up", task: "Combine both excerpts" },
      "submit-repeat",
    );
    const repeated = harness.execution.requests[2];
    const repeatedItems = harness.bridge.priorEvidenceItems(
      repeated.priorContext.priorEvidence,
      (text) => text,
      { ...repeated.priorContext.priorImport!, sessionId: repeated.sessionId },
    );
    answerText = `Earlier [${newAlias}]. Later [${fresh.conversationEvidenceId}].`;
    ownEvidence = [];
    harness.execution.finish(
      2,
      await adapter.run({
        ...repeated,
        priorContext: { ...repeated.priorContext, priorEvidenceItems: repeatedItems },
      }),
    );
    await settle();

    const combined = await delegator.getResult(id, repeat.runId);
    if (combined.state !== "completed") throw new Error("The second follow-up did not complete.");
    expect(combined.outcome.evidence).toHaveLength(2);
    const historical = combined.outcome.evidence.find(
      (item) => item.subAgentEvidenceId === newAlias,
    )!;
    const recent = combined.outcome.evidence.find(
      (item) => item.subAgentEvidenceId === fresh.conversationEvidenceId,
    )!;
    expect(combined.outcome.answerText).toBe(
      `Earlier [${historical.conversationEvidenceId}]. Later [${recent.conversationEvidenceId}].`,
    );
    expect([historical.conversationSourceId, recent.conversationSourceId]).toEqual([
      prior.conversationSourceId,
      prior.conversationSourceId,
    ]);
    expect(historical.conversationRevisionId).not.toBe(recent.conversationRevisionId);
    expect(repository.commits).toHaveLength(3);
    const combinedSaved = repository.commits
      .at(-1)!
      .chat!.sourceRegistry!.sources.find((source) => source.id === prior.conversationSourceId)!;
    const combinedTexts = (revisionId: string) =>
      combinedSaved.revisions
        .find((revision) => revision.id === revisionId)!
        .chunks.map(({ text }) => text);
    expect(combinedTexts(historical.conversationRevisionId)).toEqual(["Text of kept"]);
    expect(combinedTexts(recent.conversationRevisionId)).toEqual(["Fresh page body"]);
    const combinedResolved = await harness.bridge.resolve(combined.outcome);
    expect(combinedResolved.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: historical.conversationEvidenceId, text: "Text of kept" }),
        expect.objectContaining({ id: recent.conversationEvidenceId, text: "Fresh page body" }),
      ]),
    );
  });

  it("keeps an equal-hash fresh read separate from a carried excerpt and charges only the fresh read", async () => {
    const budget = new FakeBudgetOwner();
    const reserve = vi.spyOn(budget, "reserve");
    const harness = importHarness({ budget });
    harness.grants.set("scope-1", scopedGrant(harness.binding));
    const delegator = harness.delegator("scope-1");
    const { session, receipt } = await launchChild(delegator, "research");
    const id = session.subAgentSessionId;
    await settle();
    const excerpt = "x".repeat(1_000);
    const url = "https://example.com/prior";
    const freshAt = "2026-10-26T10:01:00.000Z";
    harness.execution.finish(0, {
      ...executionResult("A [prior]"),
      evidence: [childEvidence("prior", { tool: "fetch_web_page", text: excerpt + " old suffix" })],
    });
    await settle();
    const first = await delegator.getResult(id, receipt.runId);
    if (first.state !== "completed") throw new Error("The first run did not complete.");
    const oldAlias = first.outcome.evidence[0].conversationEvidenceId;

    const followUp = await delegator.continue(
      id,
      { type: "follow-up", task: "More" },
      "submit-more",
    );
    await settle();
    const { priorContext } = harness.execution.requests[1];
    const [carried] = harness.bridge.priorEvidenceItems(
      priorContext.priorEvidence,
      (text) => text,
      { ...priorContext.priorImport!, sessionId: id },
    );
    harness.execution.finish(1, {
      ...executionResult(`B [${oldAlias}] [url:${url}]`),
      evidence: [
        childEvidence("prior", {
          id: oldAlias,
          tool: "fetch_web_page",
          text: carried.text,
          collectedAt: carried.collectedAt,
        }),
        childEvidence("fresh", {
          source: { kind: "web", url, title: "New retrieval" },
          text: excerpt,
          tool: "fetch_web_page",
          collectedAt: freshAt,
        }),
      ],
    });
    await settle();

    expect(reserve).toHaveBeenLastCalledWith(
      "scope-1",
      expect.objectContaining({
        action: "evidence-append",
        units: { evidenceItems: 2, documentReads: 1 },
      }),
    );

    const finished = await delegator.getResult(id, followUp.runId);
    if (finished.state !== "completed") throw new Error("The follow-up did not complete.");
    const historical = finished.outcome.evidence.find(
      (item) => item.subAgentEvidenceId === oldAlias,
    )!;
    const fresh = finished.outcome.evidence.find((item) => item.subAgentEvidenceId === "fresh")!;
    expect(finished.outcome.answerText).toBe(
      `B [${historical.conversationEvidenceId}] [${fresh.conversationEvidenceId}]`,
    );
    expect(historical.conversationSourceId).toBe(fresh.conversationSourceId);
    expect(historical.conversationRevisionId).not.toBe(fresh.conversationRevisionId);
    const active = harness.chat.registry.sources[0].revisions.find(
      ({ status }) => status === "active",
    );
    expect(active).toMatchObject({
      id: fresh.conversationRevisionId,
      capturedAt: freshAt,
      chunks: [{ source: { title: "New retrieval", retrievedAt: freshAt } }],
    });
  });

  it("S1: a failed registry save is repaired without rollback while the parent cites the source", async () => {
    const repository = new ScriptedChatRepository();
    const harness = importHarness({
      save: (sourceRegistry) =>
        repository.commitChatDocument({ chatId: "chat-1", chat: chatInput({ sourceRegistry }) }),
    });
    const delegator = harness.delegator();
    const session = await delegator.create({ createRequestId: "create-a", title: "Task" });
    const { runId } = await delegator.run(
      session.subAgentSessionId,
      { type: "initial", task: "Find X" },
      "submit-a",
    );
    repository.failNext(new ChatStorageError("file-too-large", "too large"));
    harness.execution.finish(0, {
      ...executionResult("Child [e1]"),
      evidence: [childEvidence("e1")],
    });
    await settle();
    const failed = await delegator.getResult(session.subAgentSessionId, runId);
    const keptAfterFailure = JSON.stringify(harness.chat.registry);

    const parent = registerConversationEvidence(
      harness.chat.registry,
      [
        {
          id: "web:parent",
          source: {
            id: "web:parent",
            kind: "web",
            title: "Parent",
            url: "https://example.com/e1",
            snippet: "Text of e1",
            retrievedAt: "2026-10-26T10:00:00.000Z",
            wasContentFetched: false,
          },
          text: "Text of e1",
          contentHash: "parent",
          score: 1,
        },
      ],
      "2026-10-26T10:00:00.000Z",
    );
    harness.chat.registry = recordConversationCitationUsages(
      parent.registry,
      "message-1",
      "Parent [web:parent].",
      parent.revisionIdByEvidenceId,
    );
    const citedRevision = parent.revisionIdByEvidenceId.get("web:parent");
    harness.probes.epoch = 2;
    const next = harness.delegator("grant-1", 2);
    await next.getResult(session.subAgentSessionId, runId);
    await settle();
    const repaired = await next.getResult(session.subAgentSessionId, runId);

    expect(failed).toMatchObject({ state: "failed", error: { code: "import-failed" } });
    expect(keptAfterFailure).toContain("subagent:");
    expect(repaired.state).toBe("completed");
    if (repaired.state !== "completed") return;
    const resolved = await harness.bridge.resolve(repaired.outcome);
    const alias = repaired.outcome.evidence[0];
    const sources = harness.chat.registry.sources;
    expect(sources).toHaveLength(1);
    expect(sources[0].revisions.map((revision) => revision.id)).toContain(citedRevision);
    expect(sources[0].revisions.map((revision) => revision.id)).toContain(
      alias.conversationRevisionId,
    );
    expect(resolved.evidence.map((chunk) => chunk.id)).toEqual([alias.conversationEvidenceId]);
    expect(resolved.citations[0].id).toBe(alias.conversationEvidenceId);
    expect(resolved.provenance[0].calls[0]).toMatchObject({ tool: "search_web", query: "q" });
    const runRegistry = new ResearchEvidenceRegistry({
      createHandle: () => "result_1",
      maxWebResults: 1,
    });
    const handle = runRegistry.registerWebResult(
      { url: "https://example.com/e1", title: "Parent", snippet: "s", rank: 1 },
      { callId: "c1", query: "q" },
    );
    runRegistry.importRegisteredSnapshot(resolved);
    runRegistry.importRegisteredSnapshot(resolved);
    expect(runRegistry.snapshot().evidence.map((chunk) => chunk.id)).toEqual([
      handle.evidenceId,
      alias.conversationEvidenceId,
    ]);
    expect(runRegistry.resolveWebResult("result_1")?.evidenceId).toBe(handle.evidenceId);
    expect(JSON.stringify(repository.commits.at(-1)?.chat?.sourceRegistry)).toContain(
      alias.conversationEvidenceId,
    );
  });
});
