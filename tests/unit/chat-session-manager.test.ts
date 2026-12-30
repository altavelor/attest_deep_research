import { FileChatFilesLifecycle } from "@adapters/filesystem/FileChatFilesLifecycle";
import { AttachmentMoveError } from "@application/use-cases/chat";
import { describe, expect, it, vi } from "vitest";

import type { ChatRunRequest, ChatSessionState } from "@application/use-cases/chat";
import type { ChatSessionManager } from "@application/use-cases/chat";
import type { ResearchService, ResearchStreamEvent } from "@application/use-cases/research";
import type { ResearchRequest } from "@application/contracts/research";
import type { ChatRepository } from "@application/ports";
import type { ResearchAnswer } from "@core/answer";
import type { SaveChatInput, SavedChat, SavedChatSettings } from "@core/chat/savedChat";
import { MAX_CONCURRENT_CHAT_SESSIONS } from "@core/chat/chatSession";
import { settingsValues } from "@core/chat/diagnosticsSettings";
import { createTestSessionManager, type TestSessionManagerOptions } from "../support/chatSessions";
import { settle } from "../support/async";
import { webEvidenceId } from "@application/sources";
import { fakeChatWebPages, fakeChatWebPagesStore } from "../support/chatWebPagesFake";
import { mcpWebSource, retrieved, webSource } from "../support/factories";

const settings: SavedChatSettings = {
  chatModelProfileId: "model-id",
  indexProfileId: "index-id",
  searchMode: "indexOnly",
  contextMode: "include",
  researchMode: "instant",
};

function answerFor(text: string): ResearchAnswer {
  return {
    question: "Question?",
    answer: text,
    citations: [],
    followUpQuestions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function request(question: string): ChatRunRequest {
  return {
    question,
    chatHistory: [],
    appendQuestion: true,
    contextPaths: [],
    includeActiveFile: false,
    includeContextDiagnostics: false,
    modelLabel: "Model Label",
  };
}

type TestChatImages = NonNullable<TestSessionManagerOptions["chatImages"]>;
type TestChatFiles = NonNullable<TestSessionManagerOptions["chatFiles"]>;

function chatFiles(overrides: Partial<TestChatFiles>): TestChatFiles {
  return {
    adopt: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    sweepPending: vi.fn(async () => undefined),
    copy: vi.fn(async () => async () => undefined),
    ...overrides,
  };
}

function chatImageStore(overrides: Partial<TestChatImages>): TestChatImages {
  return {
    save: vi.fn(async () => true),
    read: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    adopt: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    size: vi.fn(async () => 0),
    ...overrides,
  };
}

interface Gate {
  emit(event: ResearchStreamEvent): void;
  end(): void;
}

/** A research service whose stream is driven event by event from the test. */
function createGatedService(): {
  service: () => ResearchService;
  gates: Gate[];
  requests: ResearchRequest[];
  serviceCalls: number;
} {
  const gates: Gate[] = [];
  const requests: ResearchRequest[] = [];
  const state = { serviceCalls: 0 };

  const service = (): ResearchService => {
    state.serviceCalls += 1;
    return {
      answer: (nextRequest: ResearchRequest) => {
        requests.push(nextRequest);
        const queue: ResearchStreamEvent[] = [];
        let notify: (() => void) | null = null;
        let ended = false;
        gates.push({
          emit: (event) => {
            queue.push(event);
            notify?.();
          },
          end: () => {
            ended = true;
            notify?.();
          },
        });
        return (async function* stream() {
          while (true) {
            while (queue.length > 0) yield queue.shift()!;
            if (ended) return;
            await new Promise<void>((resolve) => {
              notify = () => {
                notify = null;
                resolve();
              };
            });
          }
        })();
      },
    } as unknown as ResearchService;
  };

  return {
    service,
    gates,
    requests,
    get serviceCalls() {
      return state.serviceCalls;
    },
  };
}

function newSession(manager: ChatSessionManager): ChatSessionState {
  return manager.createSession(settings);
}

describe("chat session manager concurrency", () => {
  it("refuses a running, empty or missing source before saving a fork", async () => {
    const gated = createGatedService();
    const storage = createUnorderedRepository();
    const { repository } = storage;
    const { manager } = createTestSessionManager({
      repository,
      createResearchService: gated.service,
    });
    const running = newSession(manager);
    const empty = newSession(manager);
    const existing = newSession(manager);
    manager.update(existing.sessionId, {
      messages: [{ role: "user", content: "Earlier", createdAt: "2026-01-01T00:00:00.000Z" }],
    });
    await manager.save(existing.sessionId);
    await manager.start(running.sessionId, request("Running"));
    const commit = vi.spyOn(repository, "commitChatDocument");
    for (const [source, refusal] of [
      [{ sessionId: running.sessionId }, "run-active"],
      [{ sessionId: empty.sessionId }, "empty"],
      [{ chatId: "missing-chat" }, "missing"],
    ] as const) {
      await expect(manager.forkChat(source, "Fork")).resolves.toEqual({ ok: false, refusal });
    }
    await expect(manager.forkChat({ sessionId: "missing-session" }, "Fork")).resolves.toEqual({
      ok: false,
      refusal: "missing",
    });

    expect(commit).not.toHaveBeenCalled();
    storage.holdNextSave();
    const start = manager.start(existing.sessionId, request("Starting"));
    const fork = manager.forkChat({ sessionId: existing.sessionId }, "Fork");
    const finished = vi.fn();
    void fork.then(finished);
    await settle();
    expect(finished).not.toHaveBeenCalled();
    storage.releaseHeldSave();
    await start;
    await expect(fork).resolves.toEqual({ ok: false, refusal: "run-active" });
    expect(commit.mock.calls.every(([change]) => change.chatId === existing.chatId)).toBe(true);

    for (const gate of gated.gates) gate.end();
    await settle();
  });

  it("refuses rewrites without opening a document or saving live changes", async () => {
    const gated = createGatedService();
    const storage = createUnorderedRepository();
    const { manager } = createTestSessionManager({
      repository: storage.repository,
      createResearchService: gated.service,
    });
    const rewrite = vi.fn(() => null);
    const save = vi.spyOn(storage.repository, "commitChatDocument");
    const load = vi.spyOn(storage.repository, "loadChatDocument");
    const expectRefusal = async (sessionId: string, refusal: string) => {
      const writes = save.mock.calls.length;
      const loads = load.mock.calls.length;
      await expect(manager.rewriteSession(sessionId, rewrite)).resolves.toEqual({
        ok: false,
        refusal,
      });
      expect(save).toHaveBeenCalledTimes(writes);
      expect(load).toHaveBeenCalledTimes(loads);
      expect(rewrite).not.toHaveBeenCalled();
    };

    const running = Array.from({ length: MAX_CONCURRENT_CHAT_SESSIONS }, () => newSession(manager));
    const queued = newSession(manager);
    await expectRefusal("missing-session", "missing");
    await expectRefusal(queued.sessionId, "unsaved");

    for (const session of running) await manager.start(session.sessionId, request("Running"));
    await settle();
    await expectRefusal(running[0]!.sessionId, "run-active");

    storage.holdNextSave();
    const start = manager.start(queued.sessionId, request("Waiting for a slot"));
    await settle();
    expect(queued.status).toBe("idle");
    await expectRefusal(queued.sessionId, "run-active");
    storage.releaseHeldSave();
    await start;
    expect(queued.status).toBe("queued");

    storage.holdNextSave();
    manager.stop(queued.sessionId);
    await settle();
    expect(queued.status).toBe("interrupted");
    await expectRefusal(queued.sessionId, "run-active");
    storage.releaseHeldSave();
    await settle();

    storage.holdNextSave();
    gated.gates[0]!.emit({ type: "complete", answer: answerFor("Finished") });
    gated.gates[0]!.end();
    await settle();
    expect(running[0]!.status).toBe("completed");
    await expectRefusal(running[0]!.sessionId, "run-active");
    storage.releaseHeldSave();
    await settle();

    let releaseRewrite = (): void => {};
    const held = new Promise<null>((resolve) => (releaseRewrite = () => resolve(null)));
    const blockedRewrite = vi.fn(() => held);
    const first = manager.rewriteSession(queued.sessionId, blockedRewrite);
    await settle();
    expect(blockedRewrite).toHaveBeenCalledOnce();
    await expectRefusal(queued.sessionId, "run-active");
    releaseRewrite();
    await expect(first).resolves.toMatchObject({ ok: true });
    for (const gate of gated.gates.slice(1)) gate.end();
    await settle();
    await manager.dispose();
  });

  it("runs two chats independently and routes each stream to its own session", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const first = newSession(manager);
    const second = newSession(manager);

    await manager.start(first.sessionId, request("First question"));
    await manager.start(second.sessionId, request("Second question"));
    await settle();

    gated.gates[0].emit({ type: "delta", content: "Alpha" });
    gated.gates[1].emit({ type: "delta", content: "Beta" });
    await settle();

    expect(first.messages.at(-1)?.content).toBe("Alpha");
    expect(second.messages.at(-1)?.content).toBe("Beta");
    expect(first.chatId).not.toBe(second.chatId);
    expect(first.status).toBe("running");
    expect(second.status).toBe("running");
  });

  it("stops only the requested session", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const first = newSession(manager);
    const second = newSession(manager);
    await manager.start(first.sessionId, request("First"));
    await manager.start(second.sessionId, request("Second"));
    await settle();

    manager.stop(first.sessionId);
    gated.gates[0].end();
    await settle();

    expect(first.status).toBe("interrupted");
    expect(second.status).toBe("running");
    expect(gated.requests[0].signal?.aborted).toBe(true);
    expect(gated.requests[1].signal?.aborted).toBe(false);
  });

  it("queues a run beyond the concurrency limit without creating model resources", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const sessions: ChatSessionState[] = [];
    for (let index = 0; index <= MAX_CONCURRENT_CHAT_SESSIONS; index += 1) {
      const session = newSession(manager);
      sessions.push(session);
      await manager.start(session.sessionId, request(`Question ${index}`));
    }
    await settle();

    const queued = sessions[MAX_CONCURRENT_CHAT_SESSIONS];
    expect(sessions.filter((session) => session.status === "running")).toHaveLength(
      MAX_CONCURRENT_CHAT_SESSIONS,
    );
    expect(queued.status).toBe("queued");
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS);
    expect(queued.chatId).not.toBeNull();
  });

  it("promotes only the oldest queued session when a slot is released", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const sessions: ChatSessionState[] = [];
    for (let index = 0; index < MAX_CONCURRENT_CHAT_SESSIONS + 2; index += 1) {
      const session = newSession(manager);
      sessions.push(session);
      await manager.start(session.sessionId, request(`Question ${index}`));
    }
    await settle();

    const [olderQueued, newerQueued] = sessions.slice(MAX_CONCURRENT_CHAT_SESSIONS);
    expect([olderQueued.status, newerQueued.status]).toEqual(["queued", "queued"]);

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    expect(olderQueued.status).toBe("running");
    expect(newerQueued.status).toBe("queued");
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS + 1);
  });

  it("removes a queued session on stop without contacting the model", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const sessions: ChatSessionState[] = [];
    for (let index = 0; index <= MAX_CONCURRENT_CHAT_SESSIONS; index += 1) {
      const session = newSession(manager);
      sessions.push(session);
      await manager.start(session.sessionId, request(`Question ${index}`));
    }
    await settle();
    const queued = sessions[MAX_CONCURRENT_CHAT_SESSIONS];

    manager.stop(queued.sessionId);
    await settle();

    expect(queued.status).toBe("interrupted");
    expect(queued.interruptionReason).toBe("user");
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS);
    const saved = await repository.loadChat(queued.chatId!);
    expect(saved?.lastRun).toMatchObject({ status: "interrupted", interruptionReason: "user" });

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS);
  });
});

describe("chat session manager slot accounting", () => {
  it("does not promote another queued run when a queued run is stopped", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const sessions: ChatSessionState[] = [];
    for (let index = 0; index < MAX_CONCURRENT_CHAT_SESSIONS + 2; index += 1) {
      const session = newSession(manager);
      sessions.push(session);
      await manager.start(session.sessionId, request(`Question ${index}`));
    }
    await settle();
    const [firstQueued, secondQueued] = sessions.slice(MAX_CONCURRENT_CHAT_SESSIONS);

    manager.stop(firstQueued.sessionId);
    await settle();

    expect(firstQueued.status).toBe("interrupted");
    expect(secondQueued.status).toBe("queued");
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS);
    expect(manager.listSessions().filter((session) => session.status === "running")).toHaveLength(
      MAX_CONCURRENT_CHAT_SESSIONS,
    );
  });
});

describe("chat session manager double submission", () => {
  it("starts one run only, even when two submissions race the first save", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const saveChat = vi.spyOn(repository, "commitChatDocument");
    const session = newSession(manager);

    const results = await Promise.all([
      manager.start(session.sessionId, request("Question?")),
      manager.start(session.sessionId, request("Question?")),
    ]);
    await settle();

    expect(results.filter((result) => result.started)).toHaveLength(1);
    expect(saveChat).toHaveBeenCalledTimes(1);
    expect(gated.serviceCalls).toBe(1);
    expect(session.messages.filter((message) => message.role === "user")).toHaveLength(1);
  });
});

describe("chat session manager promotion races", () => {
  async function fillSlotsAndQueueOne(manager: ChatSessionManager): Promise<ChatSessionState[]> {
    const sessions: ChatSessionState[] = [];
    for (let index = 0; index <= MAX_CONCURRENT_CHAT_SESSIONS; index += 1) {
      const session = newSession(manager);
      sessions.push(session);
      await manager.start(session.sessionId, request(`Question ${index}`));
    }
    await settle();
    return sessions;
  }

  it("finishes a session stopped while its promotion write is still in flight", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const sessions = await fillSlotsAndQueueOne(manager);
    const promoted = sessions[MAX_CONCURRENT_CHAT_SESSIONS];
    let releaseWrite = (): void => {};
    vi.spyOn(repository, "setChatRunState").mockImplementation(
      () => new Promise((resolve) => (releaseWrite = () => resolve(null))),
    );

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    expect(promoted.status).toBe("running");

    manager.stop(promoted.sessionId);
    releaseWrite();
    await settle();

    expect(promoted.status).toBe("interrupted");
    expect(manager.canDeleteChat(promoted.chatId!)).toBe(true);
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS);
  });

  it("never exceeds the slot limit when a new run starts during a promotion write", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const sessions = await fillSlotsAndQueueOne(manager);
    const promoted = sessions[MAX_CONCURRENT_CHAT_SESSIONS];
    let releaseWrite = (): void => {};
    vi.spyOn(repository, "setChatRunState").mockImplementation(
      () => new Promise((resolve) => (releaseWrite = () => resolve(null))),
    );

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    const latecomer = newSession(manager);
    await manager.start(latecomer.sessionId, request("Latecomer"));
    await settle();
    releaseWrite();
    await settle();

    expect(latecomer.status).toBe("queued");
    expect(promoted.status).toBe("running");
    expect(manager.listSessions().filter((session) => session.status === "running")).toHaveLength(
      MAX_CONCURRENT_CHAT_SESSIONS,
    );
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS + 1);
  });

  it("queues a new run while other sessions are already waiting", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    await fillSlotsAndQueueOne(manager);
    manager.stop(manager.listSessions()[0].sessionId);
    gated.gates[0].end();
    const latecomer = newSession(manager);
    await manager.start(latecomer.sessionId, request("Latecomer"));
    await settle();

    expect(
      manager.listSessions().filter((session) => session.status === "running").length,
    ).toBeLessThanOrEqual(MAX_CONCURRENT_CHAT_SESSIONS);
  });
});

describe("chat session manager persistence", () => {
  it("persists exactly once at run start and once at completion", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const saveChat = vi.spyOn(repository, "commitChatDocument");
    const session = newSession(manager);
    const metrics = { inputTokens: 10, outputTokens: 5, cachedInputTokens: 6, requests: 1 };
    expect(session.runMetrics).toBeNull();
    session.runMetrics = metrics;

    await manager.start(session.sessionId, request("Question?"));
    await settle();
    expect(saveChat).toHaveBeenCalledTimes(1);
    expect(session.runMetrics).toBeNull();

    gated.requests[0].onRunMetrics?.(metrics);

    const kinds: string[] = [];
    manager.subscribe((change) => kinds.push(change.kind));
    gated.gates[0].emit({ type: "delta", content: "One" });
    gated.gates[0].emit({ type: "delta", content: "Two" });
    gated.gates[0].emit({ type: "reasoning", segmentId: "r1", content: "Thinking" });
    await settle();
    expect(kinds).toEqual(["answer-text", "answer-text", "active-message"]);
    expect(saveChat).toHaveBeenCalledTimes(1);

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    expect(saveChat).toHaveBeenCalledTimes(2);
    expect(session.status).toBe("completed");
    expect(session.runMetrics).toEqual(metrics);
  });

  it("persists an unread completion when no view is attached", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    expect(session.unreadCompletion).toBe(true);
    const saved = await repository.loadChat(session.chatId!);
    expect(saved?.unreadCompletion).toBe(true);
    expect(saved?.lastRun).toMatchObject({ status: "completed" });
  });

  it("leaves completion read when an attached view is showing that chat", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const session = newSession(manager);
    manager.attachView(() => session.sessionId);
    await manager.start(session.sessionId, request("Question?"));
    await settle();

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    expect(session.unreadCompletion).toBe(false);
  });

  it("clears the unread marker when the chat is viewed", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    await manager.markViewed(session.sessionId);

    expect(session.unreadCompletion).toBe(false);
    expect((await repository.loadChat(session.chatId!))?.unreadCompletion).toBe(false);
  });
});

describe("chat session manager row status", () => {
  it("announces a completed run only until the chat is opened", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    const summaryOf = async () => (await repository.listChats())[0];
    expect(manager.rowStatus(await summaryOf())).toBe("completed");

    await manager.markViewed(session.sessionId);

    expect(manager.rowStatus(await summaryOf())).toBe("idle");
  });

  it("applies the same rule to a chat that has no summary yet", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    const withoutSummary = { id: session.chatId!, unreadCompletion: false };
    expect(manager.rowStatus(withoutSummary)).toBe("completed");

    await manager.markViewed(session.sessionId);

    expect(manager.rowStatus(withoutSummary)).toBe("idle");
  });

  it("announces an interrupted run only until the chat is opened", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    manager.stop(session.sessionId);
    gated.gates[0].end();
    await settle();

    const summaryOf = async () => (await repository.listChats())[0];
    expect(manager.rowStatus(await summaryOf())).toBe("interrupted");

    await manager.markViewed(session.sessionId);

    expect(manager.rowStatus(await summaryOf())).toBe("idle");
  });

  it("keeps a failed marker after the chat was opened", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit(null as never);
    await settle();

    const summaryOf = async () => (await repository.listChats())[0];
    expect(manager.rowStatus(await summaryOf())).toBe("failed");

    await manager.markViewed(session.sessionId);

    expect(manager.rowStatus(await summaryOf())).toBe("failed");
  });

  it("reads a restored chat's row status from its persisted run", async () => {
    const { manager, repository } = createTestSessionManager();
    await repository.saveChat({
      id: "restored",
      messages: [{ role: "user", content: "Question?", createdAt: "2026-01-01T00:00:00.000Z" }],
      lastAnswer: null,
      attachedContextPaths: [],
      chatSettings: settings,
      unreadCompletion: true,
      lastRun: {
        runId: "run-old",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:01:00.000Z",
        status: "completed",
      },
    });
    const summary = (await repository.listChats())[0];

    expect(manager.rowStatus(summary)).toBe("completed");
    expect(manager.rowStatus({ ...summary, unreadCompletion: false })).toBe("idle");
  });
});

describe("chat session manager deletion guard", () => {
  it("deletes web pages after the terminal chat is removed and logs storage errors", async () => {
    const gated = createGatedService();
    const logError = vi.fn();
    const storageError = new Error("Cannot delete the web index.");
    const deletePages = vi.fn(async (id: string) => {
      expect(await repository.loadChat(id)).toBeNull();
      throw storageError;
    });
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
      logError,
      webPages: {
        open: () => {
          throw new Error("The test only deletes the web index.");
        },
        copy: vi.fn(),
        delete: deletePages,
        dispose: () => undefined,
      },
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    const chatId = session.chatId!;

    expect(manager.canDeleteChat(chatId)).toBe(false);
    await expect(manager.deleteChat(chatId)).rejects.toThrow();
    expect(await repository.loadChat(chatId)).not.toBeNull();

    manager.stop(session.sessionId);
    gated.gates[0].end();
    await settle();

    expect(manager.canDeleteChat(chatId)).toBe(true);
    await manager.deleteChat(chatId);
    expect(await repository.loadChat(chatId)).toBeNull();
    expect(deletePages).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(logError).toHaveBeenCalledWith(storageError);
  });

  it("deletes the pictures of a chat with it, keeps deleting when that fails and retries it with the next delete of all chats", async () => {
    const logError = vi.fn();
    const failure = new Error("Cannot delete the pictures.");
    const remove = vi.fn(async (_owner: unknown) => {
      if (remove.mock.calls.length === 1) throw failure;
    });
    const { manager, repository } = createTestSessionManager({
      logError,
      chatFiles: chatFiles({ delete: remove }),
    });
    await repository.saveChat({
      id: "chat-a",
      title: "chat-a",
      createdAt: "2026-06-01T09:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
      messages: [],
      lastAnswer: null,
      attachedContextPaths: [],
      chatSettings: settings,
      unreadCompletion: false,
    });

    await manager.deleteChat("chat-a");
    expect(await repository.loadChat("chat-a")).toBeNull();
    expect(remove).toHaveBeenLastCalledWith({ kind: "chat", id: "chat-a" });
    expect(logError).toHaveBeenCalledWith(failure);

    await manager.deleteAllChats();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenLastCalledWith({ kind: "chat", id: "chat-a" });
    await manager.deleteAllChats();
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("moves the pictures of a new chat to it before its run begins, deletes those of a discarded session and reads a chat's pictures by its owner", async () => {
    const order: string[] = [];
    const gated = createGatedService();
    let moved!: () => void;
    const moving = new Promise<void>((resolve) => (moved = resolve));
    const adopt = vi.fn(async () => {
      order.push("adopt-images");
      await moving;
    });
    const adoptFiles = vi.fn(async (_sessionId: string, _chatId: string) => {
      order.push("adopt-files");
    });
    const remove = vi.fn(async () => undefined);
    const removeFiles = vi.fn(async () => undefined);
    const logError = vi.fn();
    const read = vi.fn(async () => ({
      bytes: new Uint8Array([1]),
      mimeType: "image/png" as const,
    }));
    const { manager, repository } = createTestSessionManager({
      logError,
      createResearchService: () => {
        order.push("run");
        return gated.service();
      },
      chatImages: chatImageStore({ read }),
      chatFiles: new FileChatFilesLifecycle({
        images: chatFiles({ adopt, delete: remove }),
        files: chatFiles({ adopt: adoptFiles, delete: removeFiles }),
      }),
    });

    const discarded = newSession(manager);
    manager.discardSession(discarded.sessionId);
    await settle();
    expect(remove).toHaveBeenCalledWith({ kind: "pending", sessionId: discarded.sessionId });
    expect(removeFiles).toHaveBeenCalledWith({ kind: "pending", sessionId: discarded.sessionId });

    const session = newSession(manager);
    await manager.readChatImage(session.sessionId, "one");
    expect(read).toHaveBeenLastCalledWith({ kind: "pending", sessionId: session.sessionId }, "one");
    const starting = manager.start(session.sessionId, request("Question?"));
    await settle();
    expect(order).toEqual(["adopt-images"]);
    moved();
    await starting;
    await settle();
    await manager.readChatImage(session.sessionId, "one");

    expect(adopt).toHaveBeenCalledExactlyOnceWith(session.sessionId, session.chatId);
    expect(order).toEqual(["adopt-images", "adopt-files", "run"]);
    expect(read).toHaveBeenLastCalledWith({ kind: "chat", id: session.chatId }, "one");
    expect(await manager.readChatImage("missing", "one")).toBeUndefined();

    const failure = new Error("disk full");
    adopt.mockRejectedValueOnce(failure);
    const second = newSession(manager);
    expect(await manager.start(second.sessionId, request("Again?"))).toEqual({ started: true });
    expect(logError).toHaveBeenCalledWith(failure);

    adoptFiles.mockRejectedValueOnce(failure);
    const picture = {
      id: "one",
      chatImage: "one",
      mimeType: "image/png" as const,
      width: 1,
      height: 1,
      bytes: 1,
    };
    const pictured = newSession(manager);
    expect(
      await manager.start(pictured.sessionId, {
        ...request("And the picture?"),
        attachments: [picture],
      }),
    ).toEqual({ started: false, error: new AttachmentMoveError() });
    expect(pictured).toMatchObject({ chatId: null, messages: [] });

    const withFile = { ...request("And the file?"), contextPaths: ["attest-file:one/a.md"] };
    const saved = (await repository.listChats()).length;
    adoptFiles.mockRejectedValueOnce(failure);
    const third = newSession(manager);
    expect(await manager.start(third.sessionId, withFile)).toEqual({
      started: false,
      error: new AttachmentMoveError(),
    });
    expect(third).toMatchObject({ chatId: null, status: "idle", messages: [] });
    expect(await repository.listChats()).toHaveLength(saved);
    const kept = adoptFiles.mock.lastCall![1];
    expect(await manager.start(third.sessionId, withFile)).toEqual({ started: true });
    expect(third.chatId).toBe(kept);
    expect((await repository.loadChat(kept))?.messages[0]).toMatchObject({
      content: "And the file?",
    });

    adoptFiles.mockRejectedValueOnce(failure);
    const dropped = newSession(manager);
    await manager.start(dropped.sessionId, withFile);
    const reserved = adoptFiles.mock.lastCall![1];
    manager.discardSession(dropped.sessionId);
    await settle();
    expect(removeFiles).toHaveBeenCalledWith({ kind: "chat", id: reserved });
    expect(removeFiles).toHaveBeenLastCalledWith({
      kind: "pending",
      sessionId: dropped.sessionId,
    });

    let release!: () => void;
    adoptFiles.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const last = newSession(manager);
    const late = manager.start(last.sessionId, request("Unloading?"));
    await settle();
    let disposed = false;
    const disposal = manager.dispose().then(() => (disposed = true));
    await settle();
    expect(disposed).toBe(false);
    release();
    await disposal;
    expect(await late).toEqual({ started: false });
  });

  it("deletes every saved chat except a running one and counts storage failures", async () => {
    const gated = createGatedService();
    const logError = vi.fn();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
      logError,
    });
    const running = newSession(manager);
    await manager.start(running.sessionId, request("Question?"));
    await settle();
    const idle = ["idle-a", "idle-b", "idle-c"];
    for (const id of idle) {
      await repository.saveChat({
        id,
        title: id,
        createdAt: "2026-06-01T09:00:00.000Z",
        updatedAt: "2026-06-01T10:00:00.000Z",
        messages: [],
        lastAnswer: null,
        attachedContextPaths: [],
        chatSettings: settings,
        unreadCompletion: false,
      });
    }
    const deleteChat = repository.deleteChat.bind(repository);
    vi.spyOn(repository, "deleteChat").mockImplementation(async (id) => {
      if (id === "idle-b") throw new Error("Vault is read-only.");
      await deleteChat(id);
    });

    const result = await manager.deleteAllChats();

    expect(result).toEqual({ deleted: 2, kept: 1, failed: 1, pagesKept: 0 });
    expect((await repository.listChats()).map((chat) => chat.id).sort()).toEqual(
      ["idle-b", running.chatId!].sort(),
    );
    expect(logError).toHaveBeenCalledOnce();
  });

  it("counts the saved web pages that stay behind and retries them on the next delete all", async () => {
    const deletePages = vi
      .fn<(id: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Cannot delete the web index."))
      .mockResolvedValue(undefined);
    const logError = vi.fn();
    const { manager, repository } = createTestSessionManager({
      logError,
      webPages: {
        open: () => {
          throw new Error("The test only deletes the web index.");
        },
        copy: vi.fn(),
        delete: deletePages,
        dispose: () => undefined,
      },
    });
    await repository.saveChat({
      id: "idle-a",
      title: "idle-a",
      createdAt: "2026-06-01T09:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
      messages: [],
      lastAnswer: null,
      attachedContextPaths: [],
      chatSettings: settings,
      unreadCompletion: false,
    });

    expect(await manager.deleteAllChats()).toEqual({
      deleted: 1,
      kept: 0,
      failed: 0,
      pagesKept: 1,
    });
    expect(logError).toHaveBeenCalledOnce();

    expect(await manager.deleteAllChats()).toEqual({
      deleted: 0,
      kept: 0,
      failed: 0,
      pagesKept: 0,
    });
    expect(deletePages.mock.calls.map(([id]) => id)).toEqual(["idle-a", "idle-a"]);
  });

  it("skips an ordinary save while the run-start save of the same chat is in flight", async () => {
    const gated = createGatedService();
    const repository = createUnorderedRepository();
    const { manager } = createTestSessionManager({
      createResearchService: gated.service,
      repository: repository.repository,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();

    repository.holdNextSave();
    const start = manager.start(session.sessionId, request("Follow-up?"));
    await settle();
    const saveChat = vi.spyOn(repository.repository, "commitChatDocument");

    await manager.save(session.sessionId);

    expect(saveChat).not.toHaveBeenCalled();

    repository.releaseHeldSave();
    await start;
    await settle();
    expect(session.status).toBe("running");
  });

  it("waits for an ordinary save to land before deleting the chat", async () => {
    const gated = createGatedService();
    const repository = createUnorderedRepository();
    const { manager } = createTestSessionManager({
      createResearchService: gated.service,
      repository: repository.repository,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    const chatId = session.chatId!;

    repository.holdNextSave();
    const save = manager.save(session.sessionId);
    await settle();
    const deletion = manager.deleteChat(chatId);
    await settle();
    repository.releaseHeldSave();
    await save;
    await deletion;
    await settle();

    expect(await repository.repository.loadChat(chatId)).toBeNull();
    expect(manager.getSessionByChatId(chatId)).toBeUndefined();
  });

  it("refuses a deletion that races the run-start save of the same chat", async () => {
    const gated = createGatedService();
    const repository = createUnorderedRepository();
    const { manager } = createTestSessionManager({
      createResearchService: gated.service,
      repository: repository.repository,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    const chatId = session.chatId!;

    repository.holdNextSave();
    const start = manager.start(session.sessionId, request("Follow-up?"));
    await settle();

    const deletion = manager.deleteChat(chatId);
    repository.releaseHeldSave();

    await expect(deletion).rejects.toThrow();
    await expect(start).resolves.toMatchObject({ started: true });
    await settle();

    expect(session.status).toBe("running");
    expect(await repository.repository.loadChat(chatId)).not.toBeNull();
    expect(manager.getSessionByChatId(chatId)).toBe(session);
  });

  it("refuses a run start that races an in-flight deletion of its chat", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    const chatId = session.chatId!;

    let releaseDelete = (): void => {};
    const held = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const deleteChat = repository.deleteChat.bind(repository);
    vi.spyOn(repository, "deleteChat").mockImplementationOnce(async (id) => {
      await held;
      await deleteChat(id);
    });

    const deletion = manager.deleteChat(chatId);
    await settle();
    const start = await manager.start(session.sessionId, request("Follow-up?"));
    releaseDelete();
    await deletion;
    await settle();

    expect(start.started).toBe(false);
    expect(gated.serviceCalls).toBe(1);
    expect(await repository.loadChat(chatId)).toBeNull();
  });

  it("keeps the session and its chat when the repository refuses the deletion", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    const chatId = session.chatId!;
    vi.spyOn(repository, "deleteChat").mockRejectedValue(new Error("Vault is read-only."));

    await expect(manager.deleteChat(chatId)).rejects.toThrow("Vault is read-only.");

    expect(manager.getSessionByChatId(chatId)).toBe(session);
    expect(manager.listSessions()).toContain(session);
    manager.update(session.sessionId, { attachedContextPaths: ["kept.md"] });
    await manager.save(session.sessionId);
    expect((await repository.loadChat(chatId))?.attachedContextPaths).toEqual(["kept.md"]);
  });
});

describe("chat session manager deletion guard for queued and stopping chats", () => {
  it("keeps the guard while a chat is queued or stopping", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const sessions: ChatSessionState[] = [];
    for (let index = 0; index <= MAX_CONCURRENT_CHAT_SESSIONS; index += 1) {
      const session = newSession(manager);
      sessions.push(session);
      await manager.start(session.sessionId, request(`Question ${index}`));
    }
    await settle();
    const queued = sessions[MAX_CONCURRENT_CHAT_SESSIONS];
    const running = sessions[0];

    expect(queued.status).toBe("queued");
    expect(manager.canDeleteChat(queued.chatId!)).toBe(false);
    await expect(manager.deleteChat(queued.chatId!)).rejects.toThrow();

    manager.stop(running.sessionId);
    expect(running.status).toBe("stopping");
    expect(manager.canDeleteChat(running.chatId!)).toBe(false);
    await expect(manager.deleteChat(running.chatId!)).rejects.toThrow();
    expect(await repository.loadChat(running.chatId!)).not.toBeNull();
  });
});

describe("chat session manager activity", () => {
  it("counts running sessions and unread completions separately", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const running = newSession(manager);
    const completed = newSession(manager);
    await manager.start(running.sessionId, request("Running"));
    await manager.start(completed.sessionId, request("Completed"));
    await settle();

    gated.gates[1].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[1].end();
    await settle();

    expect(manager.activity(await repository.listChats())).toEqual({
      runningCount: 1,
      unreadCompletedCount: 1,
    });
  });
});

describe("chat session manager lifecycle", () => {
  it("interrupts every live run on dispose and persists it best effort", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const running = newSession(manager);
    await manager.start(running.sessionId, request("Question?"));
    await settle();
    gated.gates[0].emit({ type: "delta", content: "Partial" });
    await settle();

    const disposal = manager.dispose();

    expect(running.status).toBe("interrupted");
    expect(running.interruptionReason).toBe("plugin-unload");
    expect(gated.requests[0].signal?.aborted).toBe(true);
    await disposal;
    const saved = await repository.loadChat(running.chatId!);
    expect(saved?.lastRun).toMatchObject({
      status: "interrupted",
      interruptionReason: "plugin-unload",
    });
  });

  it("passes the persisted chat ID to each turn and marks only the web pages cited in its answer", async () => {
    const webPages = fakeChatWebPages();
    const markCited = vi.spyOn(webPages, "markCited");
    const store = fakeChatWebPagesStore();
    vi.spyOn(store, "open").mockReturnValue(webPages);
    const gated = createGatedService();
    const createResearchService = vi.fn<
      NonNullable<Parameters<typeof createTestSessionManager>[0]>["createResearchService"] & {}
    >(gated.service);
    const { manager } = createTestSessionManager({ createResearchService, webPages: store });
    const session = manager.createSession({ ...settings, thinkingLevel: "conservative" });
    await manager.start(session.sessionId, request("Question"));
    await settle();

    const cited = retrieved("web:cited", webSource("https://example.com/cited"), "Cited text.");
    const unused = retrieved("web:unused", webSource("https://example.com/unused"), "Unused text.");
    const mcpSource = mcpWebSource();
    const fromMcp = retrieved("web:mcp", mcpSource, "Text an MCP server supplied.");
    const answer = gated.requests[0]!.finalizeAnswer!({
      ...answerFor("A claim [web:cited] and another [web:mcp]."),
      evidence: [cited, unused, fromMcp],
    });
    gated.gates[0].emit({ type: "complete", answer });
    gated.gates[0].end();
    await settle();
    await manager.start(session.sessionId, { ...request("Again"), thinking: true });
    await settle();

    expect(createResearchService.mock.calls.map((entry) => entry[3])).toEqual([
      { mode: "instant", thinkingLevel: "conservative" },
      { mode: "thinking", thinkingLevel: "conservative" },
    ]);
    expect(createResearchService.mock.calls.map((entry) => entry[1])).toEqual([
      session.chatId,
      session.chatId,
    ]);
    const [firstStop, nextStop] = createResearchService.mock.calls.map((entry) => entry[2]);
    expect(firstStop).toBe(gated.requests[0]?.signal);
    expect(nextStop).toBe(gated.requests[1]?.signal);
    expect(firstStop?.aborted).toBe(false);
    expect(nextStop).not.toBe(firstStop);
    expect(session.chatId).toBeTruthy();
    expect(store.open).toHaveBeenCalledWith(session.chatId);
    expect(markCited).toHaveBeenCalledExactlyOnceWith([
      webEvidenceId("https://example.com/cited"),
      webEvidenceId(mcpSource.url),
    ]);
    await manager.dispose();
  });

  it("leaves the chat index alone when a run keeps its pages to itself", async () => {
    const webPages = fakeChatWebPages();
    const markCited = vi.spyOn(webPages, "markCited");
    const store = fakeChatWebPagesStore();
    vi.spyOn(store, "open").mockReturnValue(webPages);
    const gated = createGatedService();
    const { manager } = createTestSessionManager({
      createResearchService: (...args: Parameters<typeof gated.service>) =>
        Object.assign(gated.service(...args), { keepsPagesOfRun: true }),
      webPages: store,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question"));
    await settle();

    const cited = retrieved("web:cited", webSource("https://example.com/cited"), "Cited text.");
    const answer = gated.requests[0]!.finalizeAnswer!({
      ...answerFor("A claim [web:cited]."),
      evidence: [cited],
    });
    gated.gates[0].emit({ type: "complete", answer });
    gated.gates[0].end();
    await settle();

    expect(markCited).not.toHaveBeenCalled();
    await manager.dispose();
  });

  it("abandons a run whose first save finished after dispose", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const session = newSession(manager);

    const start = manager.start(session.sessionId, request("Question?"));
    await manager.dispose();
    const result = await start;
    await settle();

    expect(result.started).toBe(false);
    expect(session.status).toBe("idle");
    expect(gated.serviceCalls).toBe(0);
  });

  it("does not overwrite a terminal save that was in flight when dispose ran", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();

    const realSave = repository.commitChatDocument.bind(repository);
    let releaseTerminalSave = (): void => {};
    const pending = new Promise<void>((resolve) => (releaseTerminalSave = () => resolve()));
    vi.spyOn(repository, "commitChatDocument").mockImplementation(async (change) => {
      await pending;
      return realSave(change);
    });

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    expect(session.status).toBe("completed");

    const disposal = manager.dispose();
    releaseTerminalSave();
    await disposal;
    await settle();

    expect(session.status).toBe("completed");
    expect((await repository.loadChat(session.chatId!))?.lastRun).toMatchObject({
      status: "completed",
    });
  });

  it("keeps the slot of a resubmitted chat when the previous terminal write lands", async () => {
    const gated = createGatedService();
    const repository = createUnorderedRepository();
    const { manager } = createTestSessionManager({
      createResearchService: gated.service,
      repository: repository.repository,
    });
    const session = newSession(manager);
    await manager.start(session.sessionId, request("Question?"));
    await settle();

    repository.holdNextSave();
    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    expect(session.status).toBe("completed");

    const followUp = manager.start(session.sessionId, request("Follow-up?"));
    await settle();
    repository.releaseHeldSave();
    await followUp;
    await settle();
    expect(session.status).toBe("running");

    for (let index = 0; index < MAX_CONCURRENT_CHAT_SESSIONS; index += 1) {
      const extra = newSession(manager);
      await manager.start(extra.sessionId, request(`Extra ${index}`));
    }
    await settle();

    expect(manager.listSessions().filter((entry) => entry.status === "running")).toHaveLength(
      MAX_CONCURRENT_CHAT_SESSIONS,
    );
  });

  it("runs a queued session as soon as a slot frees while its save is in flight", async () => {
    const gated = createGatedService();
    const repository = createUnorderedRepository();
    const { manager } = createTestSessionManager({
      createResearchService: gated.service,
      repository: repository.repository,
    });
    const running: ChatSessionState[] = [];
    for (let index = 0; index < MAX_CONCURRENT_CHAT_SESSIONS; index += 1) {
      const session = newSession(manager);
      running.push(session);
      await manager.start(session.sessionId, request(`Question ${index}?`));
    }
    await settle();

    const delayed = newSession(manager);
    repository.holdNextSave();
    const start = manager.start(delayed.sessionId, request("Delayed question?"));
    await settle();

    gated.gates[0].emit({ type: "complete", answer: answerFor("Done") });
    gated.gates[0].end();
    await settle();
    expect(running[0].status).toBe("completed");

    repository.releaseHeldSave();
    await start;
    await settle();

    expect(delayed.status).toBe("running");
    expect(gated.serviceCalls).toBe(MAX_CONCURRENT_CHAT_SESSIONS + 1);
  });

  it("keeps a session whose first save is still in flight when New Chat discards it", async () => {
    const gated = createGatedService();
    const repository = createUnorderedRepository();
    const { manager } = createTestSessionManager({
      createResearchService: gated.service,
      repository: repository.repository,
    });
    const session = newSession(manager);

    repository.holdNextSave();
    const start = manager.start(session.sessionId, request("Question?"));
    await settle();

    manager.discardSession(session.sessionId);
    repository.releaseHeldSave();
    await start;
    await settle();

    expect(manager.getSession(session.sessionId)).toBe(session);
    expect(session.status).toBe("running");
    expect(session.chatId).not.toBeNull();
    expect(gated.serviceCalls).toBe(1);
  });

  it("rejects new runs after dispose", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const session = newSession(manager);
    await manager.dispose();

    const result = await manager.start(session.sessionId, request("Question?"));

    expect(result.started).toBe(false);
    expect(gated.serviceCalls).toBe(0);
  });

  it("converts a stale persisted run to interrupted while preserving updatedAt", async () => {
    const { manager, repository } = createTestSessionManager();
    await seedStaleChat(repository);

    await manager.normalizeStaleChats();

    const recovered = await repository.loadChat("stale-chat");
    expect(recovered?.lastRun).toMatchObject({
      status: "interrupted",
      interruptionReason: "crash-recovery",
    });
    expect(recovered?.updatedAt).toBe("2026-06-01T10:00:00.000Z");
    const progress = recovered?.messages.at(-1)?.researchProgress;
    expect(progress?.phase).toBe("interrupted");
    expect(progress?.reasoning).not.toHaveProperty("durationMs");
  });

  it("adopts a recovered chat as an interrupted session rather than a live run", async () => {
    const { manager, repository } = createTestSessionManager();
    await seedStaleChat(repository);
    await manager.normalizeStaleChats();
    const chat = await repository.loadChat("stale-chat");

    const session = manager.adoptChat(chat!, settings);

    expect(session.status).toBe("interrupted");
    expect(manager.getSessionByChatId("stale-chat")).toBe(session);
    expect(manager.adoptChat(chat!, settings)).toBe(session);
  });
});

/**
 * A repository that gives no ordering guarantee between concurrent writes, so
 * slot accounting cannot lean on the file adapter's per-chat mutation queue.
 */
function createUnorderedRepository(): {
  repository: ChatRepository;
  holdNextSave(): void;
  releaseHeldSave(): void;
} {
  const chats = new Map<string, SavedChat>();
  let sequence = 0;
  let hold: Promise<void> | null = null;
  let release = (): void => {};
  const store = async (input: SaveChatInput, chatId: string | undefined): Promise<SavedChat> => {
    const held = hold;
    hold = null;
    if (held) await held;
    sequence += 1;
    const id = chatId ?? `chat-${sequence}`;
    const now = input.updatedAt ?? `2026-01-01T00:00:0${sequence % 10}.000Z`;
    const chat: SavedChat = {
      schemaVersion: 4,
      id,
      title: input.title ?? "Chat",
      createdAt: input.createdAt ?? chats.get(id)?.createdAt ?? now,
      updatedAt: now,
      messages: input.messages,
      lastAnswer: input.lastAnswer,
      attachedContextPaths: [...input.attachedContextPaths],
      chatSettings: input.chatSettings,
      sourceRegistry: input.sourceRegistry ?? { sources: [] },
      unreadCompletion: input.unreadCompletion ?? chats.get(id)?.unreadCompletion ?? false,
      ...((input.lastRun ?? chats.get(id)?.lastRun)
        ? { lastRun: input.lastRun ?? chats.get(id)!.lastRun! }
        : {}),
    };
    chats.set(id, chat);
    return chat;
  };

  const repository: ChatRepository = {
    reserveChatId: () => "chat-reserved",
    listChats: async () =>
      [...chats.values()].map((chat) => ({
        id: chat.id,
        title: chat.title,
        updatedAt: chat.updatedAt,
        messageCount: chat.messages.length,
        isFavorite: chat.isFavorite === true,
        unreadCompletion: chat.unreadCompletion,
        ...(chat.lastRun ? { lastRun: chat.lastRun } : {}),
      })),
    loadChat: async (id) => chats.get(id) ?? null,
    saveChat: (input) => store(input, input.id),
    renameChat: async (id) => chats.get(id) ?? null,
    setChatFavorite: async (id) => chats.get(id) ?? null,
    setChatUnreadCompletion: async (id, unreadCompletion) => {
      const chat = chats.get(id);
      if (!chat) return null;
      const next = { ...chat, unreadCompletion };
      chats.set(id, next);
      return next;
    },
    setChatRunState: async (id, lastRun) => {
      const chat = chats.get(id);
      if (!chat) return null;
      const next = { ...chat, lastRun };
      chats.set(id, next);
      return next;
    },
    deleteChat: async (id) => {
      chats.delete(id);
    },
    loadChatDocument: async (id) => {
      const chat = chats.get(id);
      return chat ? { chat, base: { content: "", subAgents: "" } } : null;
    },
    commitChatDocument: async (change) => ({
      chat: await store(change.chat!, change.chatId ?? undefined),
      base: { content: "", subAgents: "" },
      subAgentRevision: null,
      written: true,
    }),
  };

  return {
    repository,
    holdNextSave: () => {
      hold = new Promise<void>((resolve) => (release = () => resolve()));
    },
    releaseHeldSave: () => release(),
  };
}

async function seedStaleChat(repository: ChatRepository): Promise<void> {
  await repository.saveChat({
    id: "stale-chat",
    title: "Interrupted by a crash",
    createdAt: "2026-06-01T09:00:00.000Z",
    updatedAt: "2026-06-01T10:00:00.000Z",
    messages: [
      { role: "user", content: "Question?", createdAt: "2026-06-01T10:00:00.000Z" },
      {
        role: "assistant",
        content: "Partial",
        createdAt: "2026-06-01T10:00:00.000Z",
        researchProgress: {
          phase: "streaming",
          disclosure: "auto",
          view: "expanded",
          reasoning: {
            phase: "streaming",
            segments: [],
            startedAt: "2025-12-31T00:00:00.000Z",
          },
          checkpoints: [],
          chain: [],
        },
      },
    ],
    lastAnswer: null,
    attachedContextPaths: [],
    chatSettings: settings,
    unreadCompletion: false,
    lastRun: { runId: "run-stale", startedAt: "2026-06-01T10:00:00.000Z", status: "running" },
  });
}

describe("chat session manager stop of a deep research", () => {
  it("keeps the report a stopped research had already saved and drops its other events", async () => {
    const gated = createGatedService();
    const { manager } = createTestSessionManager({ createResearchService: gated.service });
    const session = manager.createSession({ ...settings, researchMode: "deep-research" });
    await manager.start(session.sessionId, request("Tides?"));
    await settle();

    manager.stop(session.sessionId);
    const page = retrieved("web:page", webSource("https://example.com/tides"), "Tides.");
    const report = gated.requests[0]!.finalizeAnswer!({
      ...answerFor("The report."),
      evidence: [page],
    });
    gated.gates[0]!.emit({
      type: "tool-call-start",
      id: "late",
      name: "search_web",
      label: "q",
      round: 1,
    });
    gated.gates[0]!.emit({ type: "delta", content: report.answer });
    gated.gates[0]!.emit({ type: "usage", inputTokens: 7, outputTokens: 3 });
    gated.gates[0]!.emit({ type: "complete", answer: report });
    gated.gates[0]!.end();
    await settle();

    expect(session.status).toBe("completed");
    expect(session.interruptionReason).toBeNull();
    expect(session.lastAnswer?.answer).toBe("The report.");
    expect(session.messages.at(-1)).toMatchObject({
      content: "The report.",
      usage: { inputTokens: 7, outputTokens: 3 },
    });
    expect(JSON.stringify(session.messages)).not.toContain("search_web");
    expect(session.sourceRegistry.sources).toHaveLength(1);
  });
});

describe("chat session manager diagnostic journal", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");

  function sessionWithTurn(manager: ChatSessionManager): ChatSessionState {
    const session = newSession(manager);
    manager.update(session.sessionId, {
      messages: [{ role: "user", content: "Question?", createdAt: now.toISOString() }],
    });
    return session;
  }

  it("records a settings change through update only while diagnostics are kept", () => {
    const kept = createTestSessionManager({ persistDiagnostics: true }).manager;
    const dropped = createTestSessionManager().manager;
    const recorded = sessionWithTurn(kept);
    const ignored = sessionWithTurn(dropped);

    for (const [manager, session] of [
      [kept, recorded],
      [dropped, ignored],
    ] as const) {
      manager.update(session.sessionId, {
        chatSettings: { ...settings, thinkingLevel: "thorough" },
      });
    }

    expect(recorded.diagnosticJournal.entries).toEqual([
      { kind: "baseline", at: now.toISOString(), values: settingsValues(settings) },
      {
        kind: "settings.changed",
        at: now.toISOString(),
        field: "thinkingLevel",
        from: "balanced",
        to: "thorough",
      },
    ]);
    expect(ignored.diagnosticJournal.entries).toEqual([]);
  });

  it("saves a baseline stamped with the new question in the run-start snapshot", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
      persistDiagnostics: true,
      now: () => new Date("2020-01-01T00:00:00.000Z"),
    });
    const dropped = createTestSessionManager({ createResearchService: gated.service }).manager;
    const session = newSession(manager);
    const ignored = newSession(dropped);
    const resumed = newSession(manager);
    manager.update(resumed.sessionId, {
      messages: [{ role: "user", content: "Earlier?", createdAt: "2019-06-01T00:00:00.000Z" }],
    });

    await manager.start(session.sessionId, request("Question?"));
    await dropped.start(ignored.sessionId, request("Question?"));
    await manager.start(resumed.sessionId, { ...request("Earlier?"), appendQuestion: false });

    const saved = await repository.loadChat(session.chatId!);
    expect(saved?.diagnosticJournal?.entries).toEqual([
      { kind: "baseline", at: session.messages[0]!.createdAt, values: settingsValues(settings) },
    ]);
    expect(ignored.diagnosticJournal.entries).toEqual([]);
    expect(resumed.diagnosticJournal.entries[0]?.at).toBe("2020-01-01T00:00:00.000Z");
  });

  it("restores the journal when the run-start save fails, so a retry records the settings it runs with", async () => {
    const gated = createGatedService();
    const { manager, repository } = createTestSessionManager({
      createResearchService: gated.service,
      persistDiagnostics: true,
    });
    const session = newSession(manager);
    const saveChat = vi
      .spyOn(repository, "commitChatDocument")
      .mockRejectedValueOnce(new Error("Vault is read-only."));

    const failed = await manager.start(session.sessionId, request("Question?"));

    expect(failed.started).toBe(false);
    expect(session.diagnosticJournal.entries).toEqual([]);
    saveChat.mockRestore();
  });

  it("journals one compaction of a known session while diagnostics are kept", () => {
    const kept = createTestSessionManager({ persistDiagnostics: true }).manager;
    const dropped = createTestSessionManager().manager;
    const recorded = newSession(kept);
    const ignored = newSession(dropped);

    kept.recordCompaction(recorded.sessionId, 3, false);
    kept.recordCompaction("session-unknown", 5, true);
    dropped.recordCompaction(ignored.sessionId, 3, false);

    expect(recorded.diagnosticJournal.entries).toEqual([
      { kind: "baseline", at: now.toISOString(), values: settingsValues(settings) },
      { kind: "history.compacted", at: now.toISOString(), compactedCount: 3, automatic: false },
    ]);
    expect(ignored.diagnosticJournal.entries).toEqual([]);
  });
});
