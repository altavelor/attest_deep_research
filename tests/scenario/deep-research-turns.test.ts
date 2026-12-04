import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";
import { researchSectionView, type SavedChatSettings } from "@core/chat/savedChat";
import { finishedResearchReport } from "@application/use-cases/research/deep-research";
import type { ChatModelProvider } from "@core/agent";
import {
  MAX_RESEARCH_TEXT_CHARS,
  presetLimits,
  startResearchState,
} from "@core/research/deepResearch";
import { eventually } from "../support/async";
import { ChatWriteBuffer } from "@application/use-cases/chat";
import { ChatResearchState } from "@application/use-cases/chat/ChatResearchState";
import { chatSaveInput } from "@application/use-cases/chat/chatSaveInput";
import { sessionStateFromSavedChat } from "@application/use-cases/chat/chatSessionSnapshots";
import { ManualClock, chatInput } from "../support/chatDocuments";
import { createTestSessionManager } from "../support/chatSessions";
import {
  BranchModelRounds,
  PlanAndReportModel,
  StallingPlanModel,
  deepResearchService,
  pausedResearch,
  planReply,
  researchTurn,
} from "../support/deepResearch";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { FakeChatModel, FakeRetriever } from "../support/researchFakes";
import { markdownSource, retrieved } from "../support/factories";

const SETTINGS: SavedChatSettings = {
  chatModelProfileId: "profile",
  searchMode: "indexOnly",
  researchMode: "deep-research",
};

function reopen(fileSystem: MemoryFileSystem, model: ChatModelProvider, errors: unknown[] = []) {
  const repository = new FileChatRepository({ fileSystem, folder: "chats" });
  const { manager } = createTestSessionManager({
    repository,
    createResearchService: () =>
      deepResearchService(model, {
        retriever: new FakeRetriever({
          chunks: [
            retrieved("chunk-1", markdownSource("Notes/tides.md"), "The moon causes tides."),
          ],
          citations: [],
          usedFallback: false,
        }),
        modelRound: new BranchModelRounds(),
      }),
    logError: (error) => errors.push(error),
  });
  return { repository, manager };
}

describe("deep research turns through the chat runtime", () => {
  it("starts a research, keeps its pending plan across a reload and runs it on approval", async () => {
    const fileSystem = new MemoryFileSystem();
    const model = new PlanAndReportModel();
    const first = reopen(fileSystem, model);
    const session = first.manager.createSession(SETTINGS);
    await first.manager.start(session.sessionId, researchTurn("How do tides work?"));
    await eventually(() => expect(session.status).toBe("completed"));

    const second = reopen(fileSystem, model);
    const saved = await second.repository.loadChat(session.chatId!);
    const section = saved?.deepResearch?.status === "ready" ? saved.deepResearch.section : null;
    const active = section!.active!;
    expect(active.pending?.kind).toBe("plan");
    expect(active.plan?.preset).toBe("balanced");
    expect((await second.repository.listChats())[0]?.requiresUserAction).toBe(true);

    const adopted = second.manager.adoptChat(saved!, SETTINGS);
    const approve = researchTurn("Approve", {
      type: "decision",
      decision: {
        researchId: active.researchId,
        decisionId: active.pending!.decisionId,
        expectedRevision: active.revision,
        payload: { action: "approve" },
      },
    });
    await second.manager.start(adopted.sessionId, approve);
    await eventually(() => expect(adopted.status).toBe("completed"));
    await second.manager.start(adopted.sessionId, approve);
    await eventually(() => expect(adopted.status).toBe("failed"));
    expect(adopted.messages.at(-1)?.content).toContain("no longer matches the research");

    const approved = await reopen(fileSystem, model).repository.loadChat(session.chatId!);
    const finalSection =
      approved?.deepResearch?.status === "ready" ? approved.deepResearch.section : null;
    expect(finalSection).toMatchObject({
      active: null,
      history: [{ researchId: active.researchId, phase: "completed" }],
    });
    const reportMessage = approved!.messages.at(-3)!;
    expect(reportMessage.research?.researchId).toBe(active.researchId);
    const view = researchSectionView(approved!.deepResearch);
    expect(finishedResearchReport(view, approved!.messages, active.researchId)).toMatchObject({
      quality: "complete",
      markdown: reportMessage.content,
    });
    expect(finishedResearchReport(view, approved!.messages, "research-other")).toBeNull();
  });

  it("ends a research stopped or abandoned while drafting and lets a plain message start anew", async () => {
    const model = new StallingPlanModel();
    const { manager } = reopen(new MemoryFileSystem(), model);
    const session = manager.createSession(SETTINGS);
    await manager.start(session.sessionId, researchTurn("First"));
    await eventually(() => expect(model.requests).toHaveLength(1));
    manager.stop(session.sessionId);
    await eventually(() => expect(session.status).toBe("interrupted"));
    const stopped = session.deepResearch?.status === "ready" ? session.deepResearch.section : null;
    expect(stopped).toMatchObject({ active: null, history: [{ phase: "cancelled" }] });

    const leftover = startResearchState(
      "research-left",
      "Crashed ".repeat(200),
      "2026-01-01T00:00:00.000Z",
    );
    session.deepResearch = { status: "ready", section: { ...stopped!, active: leftover } };
    await manager.start(session.sessionId, researchTurn("Second"));
    await eventually(() => expect(session.status).toBe("completed"));
    const restarted =
      session.deepResearch?.status === "ready" ? session.deepResearch.section : null;
    expect(restarted?.active).toMatchObject({ question: "Second", phase: "awaiting-approval" });
    expect(restarted?.history[0]).toMatchObject({
      researchId: "research-left",
      question: "Crashed ".repeat(200).slice(0, 1000),
      phase: "failed",
      terminalReason: "Interrupted during planning.",
    });
  });

  it("keeps a chat with an unreadable section readable and refuses its research turns", async () => {
    const fileSystem = new MemoryFileSystem();
    const model = new FakeChatModel();
    const first = reopen(fileSystem, model);
    const created = await first.repository.saveChat({
      id: "chat-1",
      messages: [{ role: "user", content: "Earlier", createdAt: "2026-01-01T00:00:00.000Z" }],
      lastAnswer: null,
      attachedContextPaths: [],
      chatSettings: SETTINGS,
    });
    const path = "chats/chat-1.json";
    const raw = JSON.parse(await fileSystem.readText(path)) as Record<string, unknown>;
    await fileSystem.writeText(path, JSON.stringify({ ...raw, deepResearch: { schema: 99 } }));

    const errors: unknown[] = [];
    const second = reopen(fileSystem, model, errors);
    const saved = await second.repository.loadChat(created.id);
    expect(saved?.messages).toHaveLength(1);
    expect(saved?.deepResearch?.status).toBe("unreadable");

    const adopted = second.manager.adoptChat(saved!, SETTINGS);
    await second.manager.start(adopted.sessionId, researchTurn("Another question"));
    await eventually(() => expect(adopted.status).toBe("failed"));
    expect(adopted.messages.at(-1)?.content).toContain("research state of this chat is unreadable");
    expect(model.requests).toHaveLength(0);
    expect(errors[0]).toMatchObject({
      code: "DEEP_RESEARCH_REJECTED",
      details: { reason: "research-state-unreadable" },
    });
    expect(JSON.parse(await fileSystem.readText(path)).deepResearch).toEqual({ schema: 99 });
  });

  it("preserves the saved chat when an explicit replacement is refused", async () => {
    const fileSystem = new MemoryFileSystem();
    const model = new FakeChatModel([{ content: planReply(), isComplete: true }]);
    const { manager, repository } = reopen(fileSystem, model);
    const approvedAt = "2025-12-01T00:00:00.000Z";
    const paused = pausedResearch(true, { approvedAt });
    const budget = paused.budget!;
    const active = {
      ...paused,
      createdAt: approvedAt,
      budget: { ...budget, consumed: { ...budget.consumed, searches: 40 } },
    };
    const { id } = await repository.saveChat(
      chatInput({
        chatSettings: SETTINGS,
        researchSection: { schema: active.schema, active, history: [] },
        lastRun: {
          runId: "gathering-run",
          status: "completed",
          startedAt: active.updatedAt,
          completedAt: active.updatedAt,
        },
      }),
    );
    const saved = (await repository.loadChat(id))!;
    expect(researchSectionView(saved.deepResearch)).toMatchObject({ status: "ready", active });
    const session = manager.adoptChat(saved, SETTINGS);
    const path = `chats/${id}.json`;
    const replace = (payload: unknown, expectedRevision?: number) => {
      const view = researchSectionView(session.deepResearch);
      const current = view.status === "ready" ? view.active : null;
      if (!current?.pending) throw new Error("The test needs a pending decision.");
      return manager.start(
        session.sessionId,
        researchTurn("Replace plan", {
          type: "decision",
          decision: {
            researchId: current.researchId,
            decisionId: current.pending.decisionId,
            expectedRevision: expectedRevision ?? current.revision,
            payload,
          },
        }),
      );
    };
    const before = await fileSystem.readText(path);
    await expect(replace({ action: "replan", preset: "conservative" })).resolves.toMatchObject({
      started: false,
      error: { details: { reason: "research-generation-limit" } },
    });
    await expect(replace({ action: "replan", preset: "unknown" })).resolves.toMatchObject({
      started: false,
      error: { details: { reason: "research-invalid-decision" } },
    });
    await expect(
      replace({ action: "replan", instruction: "q".repeat(MAX_RESEARCH_TEXT_CHARS + 1) }),
    ).resolves.toMatchObject({
      started: false,
      error: { details: { reason: "research-input-too-long" } },
    });
    await expect(
      replace({ action: "replan", preset: "thorough" }, active.revision - 1),
    ).resolves.toMatchObject({
      started: false,
      error: { details: { reason: "research-stale-decision" } },
    });
    expect(await fileSystem.readText(path)).toBe(before);
    expect(model.requests).toHaveLength(0);

    await expect(replace({ action: "replan", preset: "thorough" })).resolves.toEqual({
      started: true,
    });
    await eventually(async () => {
      const replanned = await repository.loadChat(id);
      expect(replanned?.lastRun).toMatchObject({ runId: "run-1", status: "completed" });
      expect(researchSectionView(replanned?.deepResearch)).toMatchObject({
        status: "ready",
        active: {
          revision: active.revision + 1,
          pending: { kind: "plan" },
          plan: { preset: "thorough", revision: active.plan!.revision + 1 },
          budget: { consumed: { searches: 40 } },
        },
      });
    });
    const after = await fileSystem.readText(path);
    await expect(
      replace({ action: "regenerate", preset: "conservative", instruction: null }),
    ).resolves.toMatchObject({
      started: false,
      error: { details: { reason: "research-generation-limit" } },
    });
    expect(await fileSystem.readText(path)).toBe(after);
    expect(model.requests).toHaveLength(1);
  });

  it("does not let a retried batch write a section whose commit was rolled back", async () => {
    const fileSystem = new MemoryFileSystem();
    const repository = new FileChatRepository({ fileSystem, folder: "chats" });
    const previousBinding = { researchId: "research-old", preset: "balanced" as const };
    const settings = { ...SETTINGS, researchDepthBinding: previousBinding };
    const saved = await repository.saveChat(chatInput({ chatSettings: settings }));
    let failNext = true;
    const flaky = Object.create(repository) as FileChatRepository;
    flaky.commitChatDocument = (change) => {
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error("Disk busy"));
      }
      return repository.commitChatDocument(change);
    };
    const clock = new ManualClock();
    const state = sessionStateFromSavedChat("session-1", saved, settings);
    const buffer = new ChatWriteBuffer({
      repository: flaky,
      getChatId: () => state.chatId,
      onChatBound: () => undefined,
      base: null,
      baseline: null,
      now: clock.now,
      scheduleTimeout: clock.scheduleTimeout,
    });
    const research = new ChatResearchState({
      state,
      persist: () =>
        buffer.flushThrough(buffer.markChatDirty(chatSaveInput(state, false)), "barrier"),
      persistLater: () => void buffer.markChatDirty(chatSaveInput(state, false)),
    });
    const planning = startResearchState("research-1", "Q", "2026-01-01T00:00:00.000Z");

    research.bindDepth(planning.researchId, "thorough");
    await expect(research.commit(planning, null)).rejects.toThrow("Disk busy");
    expect(state.chatSettings.researchDepthBinding).toEqual(previousBinding);
    await clock.advance(60_000);

    expect(failNext).toBe(false);
    const retried = JSON.parse(await fileSystem.readText("chats/chat-1.json"));
    expect(retried.deepResearch).toBeUndefined();
    expect(retried.chatSettings.researchDepthBinding).toEqual(previousBinding);
    expect(research.read()).toEqual({ status: "ready", active: null, history: [] });
  });
});

it("persists the starting depth with the first research commit and uses it for clarification after reload", async () => {
  const fileSystem = new MemoryFileSystem();
  const model = new PlanAndReportModel();
  const first = reopen(fileSystem, {
    listModels: () => model.listModels(),
    async *streamChat() {
      const persisted = await first.repository.loadChat(session.chatId!);
      const view = researchSectionView(persisted?.deepResearch);
      expect(view).toMatchObject({ status: "ready", active: { phase: "planning" } });
      expect(persisted?.chatSettings.researchDepthBinding).toEqual({
        researchId: view.status === "ready" ? view.active?.researchId : undefined,
        preset: "conservative",
      });
      yield {
        content: JSON.stringify({
          status: "questions",
          questions: [{ prompt: "Which body of water?", suggestions: ["Ocean"] }],
        }),
        isComplete: true,
      };
    },
  });
  const session = first.manager.createSession({ ...SETTINGS, researchDepth: "conservative" });
  await first.manager.start(session.sessionId, researchTurn("How do tides work?"));
  await eventually(() => expect(session.status).toBe("completed"));
  const plannedModel = new FakeChatModel([{ content: planReply(3), isComplete: true }]);
  const second = reopen(fileSystem, plannedModel);
  const saved = (await second.repository.loadChat(session.chatId!))!;
  const view = researchSectionView(saved.deepResearch);
  expect(view).toMatchObject({ status: "ready", active: { phase: "awaiting-clarification" } });
  const adopted = second.manager.adoptChat(saved, {
    ...saved.chatSettings,
    researchDepth: "thorough",
  });
  await second.manager.start(adopted.sessionId, researchTurn("The Atlantic."));
  await eventually(() => expect(adopted.status).toBe("completed"));
  const planned = (await second.repository.loadChat(saved.id))!;
  expect(researchSectionView(planned.deepResearch)).toMatchObject({
    active: { plan: { preset: "conservative", limits: presetLimits("conservative") } },
  });
  expect(plannedModel.requests[0]?.messages[0]?.content).toContain("3 branches");
});
