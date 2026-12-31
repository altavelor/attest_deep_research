import { expect, it, vi } from "vitest";
import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";
import { ChatStorageError, type ChatWebPagesStore } from "@application/ports";
import { webEvidenceId } from "@application/sources";
import type { ChatRunRequest } from "@application/use-cases/chat";
import type { ResearchAnswer } from "@core/answer";
import {
  createConversationSourceRegistry,
  recordConversationCitationUsages,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { answerMessageId, type ChatDisplayMessage } from "@core/conversation";
import { settle } from "../support/async";
import {
  chatInput,
  DOCUMENT_CHAT_SETTINGS,
  strictVault,
  subAgentSection,
} from "../support/chatDocuments";
import { createTestSessionManager, gatedResearch } from "../support/chatSessions";
import { realSubAgentChat } from "../support/chatSubAgentWiring";
import { folder, page, setupChatWebPages } from "../support/chatWebPages";
import { fakeChatWebPages } from "../support/chatWebPagesFake";
import { retrieved, webSource } from "../support/factories";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { deferred, subAgentSessionWithRun } from "../support/subAgentSessions";

const startedAt = "2026-10-26T10:01:00.000Z";
const question: ChatDisplayMessage = {
  role: "user",
  content: "Last question",
  createdAt: startedAt,
  contextPaths: ["First.md", "Second.md"],
};
const keptAnswer: ResearchAnswer = {
  question: "Question?",
  answer: "First answer",
  citations: [],
  followUpQuestions: [],
  createdAt: "2026-10-26T10:00:05.000Z",
};
const keptMessage: ChatDisplayMessage = {
  role: "assistant",
  id: answerMessageId("parent-kept"),
  content: keptAnswer.answer,
  createdAt: keptAnswer.createdAt,
  answer: keptAnswer,
};
const lastMessage: ChatDisplayMessage = {
  role: "assistant",
  id: answerMessageId("parent-last"),
  content: "Last reply",
  createdAt: "2026-10-26T10:01:05.000Z",
};
const keptMessages = [...chatInput().messages, keptMessage];
const chatPath = "chats/chat-1.json";

function twoTurnChat() {
  return chatInput({
    messages: [...keptMessages, question, lastMessage],
    attachedContextPaths: ["First.md"],
    lastRun: { runId: "parent-last", startedAt, status: "failed" },
    unreadCompletion: true,
    timelineSequence: 6,
  });
}

function indexedPages() {
  const pages = fakeChatWebPages(undefined, () => new Date(startedAt));
  const store: ChatWebPagesStore = {
    open: () => pages,
    copy: vi.fn(),
    delete: vi.fn(),
    dispose: vi.fn(),
  };
  const keptUrl = "https://example.com/kept";
  const lastUrl = "https://example.com/last";
  const keptId = webEvidenceId(keptUrl);
  const lastId = webEvidenceId(lastUrl);
  const { registry, revisionIdByEvidenceId } = registerConversationEvidence(
    createConversationSourceRegistry(),
    [
      retrieved(keptId, webSource(keptUrl), "Kept text"),
      retrieved(lastId, webSource(lastUrl), "Last text"),
    ],
    startedAt,
  );
  const keptRegistry = recordConversationCitationUsages(registry, keptMessage.id!, "", new Map(), [
    revisionIdByEvidenceId.get(keptId)!,
  ]);
  const sourceRegistry = recordConversationCitationUsages(
    keptRegistry,
    lastMessage.id!,
    "",
    new Map(),
    [revisionIdByEvidenceId.get(lastId)!],
  );
  const seed = async () => {
    for (const [evidenceId, url] of [
      [keptId, keptUrl],
      [lastId, lastUrl],
    ]) {
      await pages.save({
        evidenceId,
        url,
        finalUrl: url,
        title: "Example",
        snippet: "",
        contentType: "text/html",
        version: "fetch",
        truncated: false,
        status: "read",
        text: "Stored page",
      });
    }
  };
  return { pages, store, sourceRegistry, keptRegistry, keptId, lastId, seed };
}

it("previews the live turn without writes and allows a first turn and refuses research and continued children", async () => {
  const web = indexedPages();
  await web.seed();
  const { manager, repository } = createTestSessionManager({ webPages: web.store });
  const saved = await repository.saveChat({ ...twoTurnChat(), sourceRegistry: web.sourceRegistry });
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const preview = {
    question: question.content,
    counts: { messages: 2, subAgentSessions: 0, webPages: 1 },
  };

  expect(await manager.previewRollback(sessionId)).toEqual({ ok: true, preview });
  expect(await repository.loadChat(saved.id)).toEqual(saved);
  expect(manager.getSession(sessionId)?.draft).toBe("");
  expect(await web.pages.get(web.lastId)).toBeDefined();

  manager.update(sessionId, {
    messages: [...keptMessages, { ...question, researchTurn: true }, lastMessage],
  });
  await expect(manager.previewRollback(sessionId)).resolves.toEqual({
    ok: false,
    refusal: "research-turn",
  });
  manager.update(sessionId, { messages: keptMessages });
  await expect(manager.previewRollback(sessionId)).resolves.toMatchObject({
    ok: true,
    preview: { question: keptMessages[0].content, counts: { messages: 2 } },
  });

  const children = realSubAgentChat(new MemoryFileSystem());
  const chat = await children.repository.saveChat(twoTurnChat());
  const { base } = (await children.repository.loadChatDocument(chat.id))!;
  const child = subAgentSessionWithRun("session-last", "parent-last", "child-last");
  const [run] = child.runs;
  await children.repository.commitChatDocument({
    chatId: chat.id,
    base,
    subAgents: subAgentSection([
      {
        ...child,
        session: { ...child.session, runCount: 2 },
        runs: [{ ...run, subAgentRunId: "child-kept", parentRunId: "parent-kept" }, run],
      },
    ]),
  });
  const childSessionId = children.manager.adoptChat(chat, DOCUMENT_CHAT_SETTINGS).sessionId;
  await expect(children.manager.previewRollback(childSessionId)).resolves.toEqual({
    ok: false,
    refusal: "sub-agent-continued",
  });
});

it("keeps the run guard through the terminal save", async () => {
  const research = gatedResearch();
  const { manager, repository } = createTestSessionManager({
    createResearchService: research.service,
  });
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const run: ChatRunRequest = {
    question: "New question",
    chatHistory: [],
    appendQuestion: true,
    contextPaths: [],
    includeActiveFile: false,
    includeContextDiagnostics: false,
    modelLabel: "Model",
  };
  const entered = deferred<void>();
  const released = deferred<void>();
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementation(async (change) => {
    if (change.chat?.lastRun?.status === "completed") {
      entered.resolve();
      await released.promise;
    }
    return commit(change);
  });

  await manager.start(sessionId, run);
  await settle();
  const refusal = { ok: false, refusal: "run-active" };
  try {
    expect(await manager.previewRollback(sessionId)).toEqual(refusal);
    research.emit(0, { type: "complete", answer: keptAnswer });
    research.end(0);
    await entered.promise;
    expect(manager.getSession(sessionId)?.status).toBe("completed");
    expect(await manager.previewRollback(sessionId)).toEqual(refusal);
    expect(await manager.rollbackLastTurn(sessionId)).toEqual(refusal);
  } finally {
    research.end(0);
    released.resolve();
    await settle();
  }
});

it("commits the rolled-back chat, restores its question, and keeps pages cited by earlier answers", async () => {
  for (const draft of ["", "Already written"]) {
    const web = indexedPages();
    await web.seed();
    const { manager, repository } = createTestSessionManager({ webPages: web.store });
    const saved = await repository.saveChat({
      ...twoTurnChat(),
      sourceRegistry: web.sourceRegistry,
      subAgentDispatches: [
        {
          parentRunId: "parent-last",
          sessionId: "session-last",
          runId: "child-last",
          eventKey: "dispatch-last",
          commandKind: "initial",
          body: "Task",
          createdAt: startedAt,
          attempt: 1,
          sequence: 5,
        },
      ],
    });
    const { base } = (await repository.loadChatDocument(saved.id))!;
    await repository.commitChatDocument({
      chatId: saved.id,
      base,
      subAgents: subAgentSection([
        subAgentSessionWithRun("session-last", "parent-last", "child-last"),
      ]),
    });
    const resolvedSettings = { ...DOCUMENT_CHAT_SETTINGS, researchMode: "instant" as const };
    const { sessionId } = manager.adoptChat(saved, resolvedSettings);
    manager.update(sessionId, { draft });
    const attachedContextPaths = ["First.md", "Second.md"];
    let save: Promise<void> | undefined;
    if (draft) {
      manager.update(sessionId, { attachedContextPaths: ["First.md", "While editing.md"] });
      save = manager.save(sessionId);
      attachedContextPaths.splice(1, 0, "While editing.md");
    }

    const outcome = await manager.rollbackLastTurn(sessionId);
    await save;
    expect(outcome).toEqual({
      ok: true,
      preview: {
        question: question.content,
        counts: { messages: 2, subAgentSessions: 1, webPages: 1 },
      },
    });
    const rolledBack = {
      messages: keptMessages,
      lastAnswer: keptAnswer,
      attachedContextPaths,
      subAgentDispatches: [],
      sourceRegistry: web.keptRegistry,
      timelineSequence: 6,
      unreadCompletion: false,
    };
    expect(await repository.loadChat(saved.id)).toMatchObject({
      ...rolledBack,
      lastRun: {
        runId: "parent-kept",
        status: "completed",
        startedAt: keptAnswer.createdAt,
        completedAt: keptAnswer.createdAt,
      },
      subAgents: { status: "ready", snapshot: { records: [] } },
    });
    expect(manager.getSession(sessionId)).toMatchObject({
      ...rolledBack,
      status: "completed",
      draft: draft ? `${question.content}\n\n${draft}` : question.content,
    });
    expect((await web.pages.list()).map((page) => page.evidenceId)).toEqual([web.keptId]);
  }
});

it("leaves the draft, pages and chat intact on refusal or failed commit and logs page failures after commit", async () => {
  for (const failure of [
    "refused",
    "unsaved",
    "unsaved-settings",
    "commit",
    "recovered",
    "late-recovery",
    "concurrent",
    "page",
  ] as const) {
    const web = indexedPages();
    await web.seed();
    const logError = vi.fn();
    const files = new MemoryFileSystem();
    const repository = new FileChatRepository({ fileSystem: files, folder: "chats" });
    const { manager } = createTestSessionManager({ repository, webPages: web.store, logError });
    const saved = await repository.saveChat({
      ...twoTurnChat(),
      sourceRegistry: web.sourceRegistry,
    });
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    manager.update(sessionId, { draft: "Already written" });
    const error = new Error("Write failed");
    const commit = repository.commitChatDocument.bind(repository);
    const intact = await files.readText(chatPath);
    if (failure === "refused") {
      await repository.saveChat(
        chatInput({ messages: [{ ...keptMessages[0], researchTurn: true }, keptMessage] }),
      );
    } else if (failure === "unsaved") {
      manager.update(sessionId, { attachedContextPaths: ["Unsaved.md"] });
    } else if (failure === "unsaved-settings") {
      manager.update(sessionId, {
        chatSettings: { ...DOCUMENT_CHAT_SETTINGS, researchMode: "thinking" },
      });
    } else if (failure === "commit") {
      vi.spyOn(repository, "commitChatDocument").mockRejectedValueOnce(error);
    } else if (failure === "recovered" || failure === "late-recovery") {
      await files.writeText(`${chatPath}.prev`, intact);
      if (failure === "recovered") {
        await files.writeText(chatPath, "{broken");
      } else {
        vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
          await files.writeText(chatPath, "{broken");
          return commit(change);
        });
      }
    } else if (failure === "concurrent") {
      vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
        await commit({
          chatId: saved.id,
          base: change.base,
          subAgents: subAgentSection([
            subAgentSessionWithRun("session-last", "parent-last", "child-last"),
          ]),
        });
        return commit(change);
      });
    } else {
      vi.spyOn(web.pages, "pruneUnchanged").mockRejectedValueOnce(error);
    }
    const before = await files.readText(chatPath);
    const result = await manager.rollbackLastTurn(sessionId);

    if (failure === "page") {
      expect(result).toMatchObject({ ok: true, preview: { counts: { webPages: 0 } } });
      expect(logError).toHaveBeenCalledExactlyOnceWith(error);
      expect(await repository.loadChat(saved.id)).toMatchObject({ messages: keptMessages });
    } else {
      const recovered = {
        ok: false,
        error: expect.objectContaining({
          code: "unreadable-section",
          message: "The saved chat could not be read in full and was left unchanged.",
        }),
      };
      const unsaved = {
        ok: false,
        error: expect.objectContaining({
          code: "document-conflict",
          message:
            "The open chat differs from the saved chat. Save or reload it before rolling back.",
        }),
      };
      const outcomes = {
        refused: { ok: false, refusal: "research-turn" },
        unsaved,
        "unsaved-settings": unsaved,
        commit: { ok: false, error },
        recovered,
        "late-recovery": recovered,
        concurrent: {
          ok: false,
          error: new ChatStorageError(
            "document-conflict",
            "The chat file was changed outside this window; reload it or keep this chat.",
          ),
        },
      };
      expect(result).toEqual(outcomes[failure]);
      if (failure === "unsaved" || failure === "unsaved-settings") {
        await manager.save(sessionId);
        await expect(manager.rollbackLastTurn(sessionId)).resolves.toMatchObject({ ok: true });
        continue;
      }
      expect(manager.getSession(sessionId)?.draft).toBe("Already written");
      if (failure === "recovered" || failure === "late-recovery") {
        expect(await files.readText(chatPath)).toBe("{broken");
        expect(await files.readText(`${chatPath}.prev`)).toBe(intact);
        expect((await repository.loadChat(saved.id))?.recoveredFrom).toBe("previous");
      } else if (failure === "concurrent") {
        expect(await repository.loadChat(saved.id)).toMatchObject({
          messages: saved.messages,
          subAgents: { status: "ready" },
        });
      } else {
        expect(await files.readText(chatPath)).toBe(before);
      }
    }
    expect(await web.pages.get(web.lastId)).toBeDefined();
  }
});

it("keeps the chat writable when the rollback cannot read it", async () => {
  const { manager, repository } = createTestSessionManager();
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const load = repository.loadChatDocument.bind(repository);
  const error = new Error("Read failed");

  for (const failingRead of [1, 2]) {
    let reads = 0;
    const spy = vi.spyOn(repository, "loadChatDocument").mockImplementation(async (id) => {
      reads += 1;
      if (reads === failingRead) throw error;
      return load(id);
    });
    await expect(manager.rollbackLastTurn(sessionId)).resolves.toEqual({ ok: false, error });
    spy.mockRestore();
    manager.update(sessionId, { attachedContextPaths: [`Read-${failingRead}.md`] });
    await manager.save(sessionId);
    expect((await repository.loadChat(saved.id))?.attachedContextPaths).toEqual([
      `Read-${failingRead}.md`,
    ]);
  }
});

it("saves attachments edited during the rollback commit without losing the draft or restored context", async () => {
  const web = indexedPages();
  await web.seed();
  const { manager, repository } = createTestSessionManager({ webPages: web.store });
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const entered = deferred<void>();
  const released = deferred<void>();
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    entered.resolve();
    await released.promise;
    return commit(change);
  });

  const pruning = deferred<void>();
  const finishPruning = deferred<void>();
  const prune = web.pages.pruneUnchanged.bind(web.pages);
  vi.spyOn(web.pages, "pruneUnchanged").mockImplementationOnce(async (candidates) => {
    pruning.resolve();
    await finishPruning.promise;
    return prune(candidates);
  });

  const rollback = manager.rollbackLastTurn(sessionId);
  await entered.promise;
  manager.update(sessionId, { attachedContextPaths: ["Added.md"], draft: "Typed during commit" });
  const save = manager.save(sessionId);
  released.resolve();
  await pruning.promise;
  const attachmentSaved = vi.fn();
  void save.then(attachmentSaved);
  await settle();
  expect(attachmentSaved).toHaveBeenCalledOnce();
  await expect(manager.rollbackLastTurn(sessionId)).resolves.toEqual({
    ok: false,
    refusal: "run-active",
  });
  manager.update(sessionId, { draft: "Typed during cleanup" });
  finishPruning.resolve();
  await expect(rollback).resolves.toMatchObject({ ok: true });
  await save;

  const attachedContextPaths = ["Second.md", "Added.md"];
  expect(manager.getSession(sessionId)).toMatchObject({
    attachedContextPaths,
    draft: `${question.content}\n\nTyped during cleanup`,
  });
  expect(await repository.loadChat(saved.id)).toMatchObject({
    messages: keptMessages,
    attachedContextPaths,
  });
});

it("refuses a run that is active on disk even when the adopted session is idle", async () => {
  const { manager, repository } = createTestSessionManager();
  const lastRun = { runId: "external", startedAt, status: "running" as const };
  const saved = await repository.saveChat({ ...twoTurnChat(), lastRun });
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);

  const refusal = { ok: false, refusal: "run-active" };
  await expect(manager.previewRollback(sessionId)).resolves.toEqual(refusal);
  await expect(manager.rollbackLastTurn(sessionId)).resolves.toEqual(refusal);
  expect(await repository.loadChat(saved.id)).toEqual(saved);
  const { base } = (await repository.loadChatDocument(saved.id))!;
  await expect(
    repository.commitChatDocument({
      chatId: saved.id,
      base,
      requireCompleteBaseline: true,
      chat: chatInput({ messages: keptMessages }),
    }),
  ).rejects.toMatchObject({ code: "run-active", message: "The saved chat has an active run." });
});

it("fences a run-state-only change while waiting for the rollback commit", async () => {
  for (const status of ["running", "completed"] as const) {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat(twoTurnChat());
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const lastRun = { runId: "external", startedAt, status };
    const commit = repository.commitChatDocument.bind(repository);
    vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
      await repository.setChatRunState(saved.id, lastRun);
      return commit(change);
    });

    const rollback = manager.rollbackLastTurn(sessionId);
    if (status === "running") {
      await expect(rollback).resolves.toEqual({ ok: false, refusal: "run-active" });
    } else {
      await expect(rollback).resolves.toMatchObject({
        ok: false,
        error: { code: "document-conflict" },
      });
    }
    expect(await repository.loadChat(saved.id)).toMatchObject({
      messages: saved.messages,
      lastRun,
    });
  }
});

it("keeps the two stored generations when replacing the rollback main file fails", async () => {
  const { adapter, fileSystem } = strictVault();
  const repository = new FileChatRepository({ fileSystem, folder: "chats" });
  const { manager } = createTestSessionManager({ repository });
  await repository.saveChat(chatInput({ messages: keptMessages }));
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const main = await fileSystem.readText(chatPath);
  const previous = await fileSystem.readText(`${chatPath}.prev`);

  adapter.failNext("rename", "chat-1.json");
  await expect(manager.rollbackLastTurn(sessionId)).resolves.toMatchObject({
    ok: false,
    error: { message: "Interrupted rename: chats/chat-1.json" },
  });
  expect(await fileSystem.readText(chatPath)).toBe(main);
  expect(await fileSystem.readText(`${chatPath}.prev`)).toBe(previous);
});

it("retains diagnostics saved independently while the rollback is awaiting commit", async () => {
  const { manager, repository } = createTestSessionManager();
  const diagnosticJournal = {
    entries: [
      { kind: "history.compacted" as const, at: startedAt, automatic: true, compactedCount: 2 },
    ],
    omitted: 0,
  };
  const saved = await repository.saveChat({ ...twoTurnChat(), diagnosticJournal });
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const latest = { ...diagnosticJournal, omitted: 2 };
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    await repository.saveChat({ ...saved, diagnosticJournal: latest });
    return commit(change);
  });

  await expect(manager.rollbackLastTurn(sessionId)).resolves.toMatchObject({ ok: true });
  expect(await repository.loadChat(saved.id)).toMatchObject({ diagnosticJournal: latest });
});

it("uses the committed chat to prune and rejects a reload belonging to another chat", async () => {
  const web = indexedPages();
  await web.seed();
  const open = vi.spyOn(web.store, "open");
  const { manager, repository } = createTestSessionManager({ webPages: web.store });
  const saved = await repository.saveChat({ ...twoTurnChat(), sourceRegistry: web.sourceRegistry });
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    const committed = await commit(change);
    vi.spyOn(repository, "loadChatDocument").mockResolvedValueOnce({
      base: committed.base,
      chat: { ...committed.chat, id: "other-chat" },
    });
    return committed;
  });

  await expect(manager.rollbackLastTurn(sessionId)).resolves.toMatchObject({ ok: true });
  expect(manager.getSession(sessionId)).toMatchObject({ chatId: saved.id, messages: keptMessages });
  expect(open.mock.calls.map(([id]) => id)).toEqual(expect.arrayContaining([saved.id]));
  expect(open.mock.calls.map(([id]) => id)).not.toContain("other-chat");
});

it("prunes only the unchanged pages of the removed turn", async () => {
  const keptPage = page("kept");
  const refreshedPage = page("refreshed", { status: "read" });
  const citedPage = page("new-citation");
  const removedPage = page("removed");
  let citations: readonly string[] = [];
  const web = setupChatWebPages(
    {},
    { loadCitations: async () => citations, now: () => new Date(startedAt) },
  );
  const { manager, repository } = createTestSessionManager({ webPages: web.store });
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  await web.pages.save(keptPage);
  await web.pages.save(refreshedPage);
  await web.pages.save(citedPage);
  await web.pages.save(removedPage);
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    await web.pages.save({ ...refreshedPage, text: "Refreshed content", version: "refetched" });
    citations = [citedPage.evidenceId, keptPage.evidenceId];
    return commit(change);
  });

  await expect(manager.rollbackLastTurn(sessionId)).resolves.toMatchObject({
    ok: true,
    preview: { counts: { webPages: 1 } },
  });
  expect(await web.pages.text(keptPage.evidenceId)).toBe(keptPage.text);
  expect(await web.pages.text(refreshedPage.evidenceId)).toBe("Refreshed content");
  expect(await web.pages.text(citedPage.evidenceId)).toBe(citedPage.text);
  expect(await web.pages.text(removedPage.evidenceId)).toBeUndefined();
});

it("leaves all page files when the manifest becomes unreadable before pruning", async () => {
  const web = setupChatWebPages({}, { now: () => new Date(startedAt) });
  const logError = vi.fn();
  const { manager, repository } = createTestSessionManager({ webPages: web.store, logError });
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  await web.pages.save(page("candidate"));
  await web.pages.save(page("untouched"));
  const manifest = `${folder}/pages.json`;
  const intact = await web.fileSystem.readText(manifest);
  const before = web.fileSystem.filePaths();
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    const committed = await commit(change);
    await web.fileSystem.writeText(manifest, "{broken");
    return committed;
  });

  await expect(manager.rollbackLastTurn(sessionId)).resolves.toMatchObject({
    ok: true,
    preview: { counts: { webPages: 0 } },
  });
  expect(logError).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Invalid chat web pages manifest." }),
  );
  expect(await web.fileSystem.readText(manifest)).toBe("{broken");
  expect(web.fileSystem.filePaths()).toEqual(before);
  await web.fileSystem.writeText(manifest, intact);
  expect(await web.pages.text("candidate")).toBe(page("candidate").text);
  expect(await web.pages.text("untouched")).toBe(page("untouched").text);
});

it.each(["external transcript edit", "recovered file"] as const)(
  "rejects queued and later saves after rollback encounters a %s",
  async (conflict) => {
    const files = new MemoryFileSystem();
    const repository = new FileChatRepository({ fileSystem: files, folder: "chats" });
    const { manager } = createTestSessionManager({ repository });
    const saved = await repository.saveChat(twoTurnChat());
    const intact = await files.readText(chatPath);
    const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
    const pending = deferred<void>();
    const proceed = deferred<void>();
    const commit = repository.commitChatDocument.bind(repository);
    vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
      pending.resolve();
      await proceed.promise;
      return commit(change);
    });

    const rollback = manager.rollbackLastTurn(sessionId);
    await pending.promise;
    manager.update(sessionId, { attachedContextPaths: ["Local.md"] });
    const code = conflict === "recovered file" ? "unreadable-section" : "document-conflict";
    const rejectedSave = expect(manager.save(sessionId)).rejects.toMatchObject({ code });
    if (conflict === "recovered file") {
      await files.writeText(`${chatPath}.prev`, intact);
      await files.writeText(chatPath, "{broken");
    } else {
      await repository.saveChat({
        ...saved,
        messages: [...saved.messages, { ...question, content: "Another window" }],
      });
    }
    const disk = await files.readText(chatPath);
    proceed.resolve();

    await expect(rollback).resolves.toMatchObject({ ok: false, error: { code } });
    await rejectedSave;
    await expect(manager.save(sessionId)).rejects.toMatchObject({ code });
    expect(manager.getSession(sessionId)?.attachedContextPaths).toEqual(["Local.md"]);
    expect(await files.readText(chatPath)).toBe(disk);
  },
);

it("retains an attachment added in the microtask following the live content check", async () => {
  let editDuringCheck: (() => void) | undefined;
  const { manager, repository } = createTestSessionManager({
    persistDiagnostics: () => {
      if (editDuringCheck) queueMicrotask(editDuringCheck);
      editDuringCheck = undefined;
      return false;
    },
  });
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  let save: Promise<void> | undefined;
  editDuringCheck = () => {
    manager.update(sessionId, { attachedContextPaths: ["First.md", "Microtask.md"] });
    save = manager.save(sessionId);
  };

  await expect(manager.rollbackLastTurn(sessionId)).resolves.toMatchObject({ ok: true });
  await save;
  expect((await repository.loadChat(saved.id))?.attachedContextPaths).toEqual([
    "First.md",
    "Second.md",
    "Microtask.md",
  ]);
});

it("settles an accepted attachment save when unloading during page cleanup", async () => {
  const web = indexedPages();
  await web.seed();
  const { manager, repository } = createTestSessionManager({ webPages: web.store });
  const saved = await repository.saveChat(twoTurnChat());
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const entered = deferred<void>();
  const cleanup = deferred<void>();
  vi.spyOn(web.pages, "pruneUnchanged").mockImplementationOnce(async () => {
    entered.resolve();
    await cleanup.promise;
    return 0;
  });

  const rollback = manager.rollbackLastTurn(sessionId);
  await entered.promise;
  manager.update(sessionId, { attachedContextPaths: ["Before unload.md"] });
  const save = manager.save(sessionId);
  await manager.dispose();
  await save;
  cleanup.resolve();
  await rollback;

  expect((await repository.loadChat(saved.id))?.attachedContextPaths).toEqual(["Before unload.md"]);
});

it("preserves concurrent settings edits even when rolling back to an empty chat", async () => {
  const notice: ChatDisplayMessage = {
    role: "assistant",
    kind: "notice",
    content: "Companion notice",
    createdAt: keptMessage.createdAt,
  };
  const cases = [
    { remaining: keptMessages, status: "completed" },
    { remaining: [], status: "idle" },
    { remaining: [notice], status: "idle" },
  ] as const;
  for (const { remaining, status } of cases) {
    const { manager, repository } = createTestSessionManager();
    const saved = await repository.saveChat({
      ...twoTurnChat(),
      messages: [...remaining, question, lastMessage],
    });
    const { sessionId } = manager.adoptChat(saved, {
      ...DOCUMENT_CHAT_SETTINGS,
      researchMode: "instant",
    });
    const entered = deferred<void>();
    const proceed = deferred<void>();
    const commit = repository.commitChatDocument.bind(repository);
    const externalSettings = { ...saved.chatSettings, chatModelProfileId: "other-profile" };
    vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
      entered.resolve();
      await proceed.promise;
      const committed = await commit(change);
      await repository.saveChat({ ...committed.chat, chatSettings: externalSettings });
      return committed;
    });

    const rollback = manager.rollbackLastTurn(sessionId);
    await entered.promise;
    const settings = manager.getSession(sessionId)!.chatSettings;
    manager.update(sessionId, { chatSettings: { ...settings, thinkingLevel: "thorough" } });
    const save = manager.save(sessionId);
    proceed.resolve();

    await expect(rollback).resolves.toMatchObject({ ok: true });
    await save;
    const expected = { ...externalSettings, thinkingLevel: "thorough" };
    expect(manager.getSession(sessionId)).toMatchObject({ status, chatSettings: expected });
    const persisted = await repository.loadChat(saved.id);
    expect(persisted).toMatchObject({ messages: remaining, chatSettings: expected });
    if (status === "idle") expect(persisted?.lastRun).toBeUndefined();
  }
});

it("keeps a manifest updated after prune staging started", async () => {
  const web = setupChatWebPages();
  await web.pages.save(page("candidate"));
  const manifest = `${folder}/pages.json`;
  const intact = await web.fileSystem.readText(manifest);
  const newer = intact.replace('"version":"first"', '"version":"refetched"');
  const rename = web.fileSystem.rename.bind(web.fileSystem);
  vi.spyOn(web.fileSystem, "rename").mockImplementation(async (from, to) => {
    await rename(from, to);
    if (to.endsWith("/.pending/journal.json")) await web.fileSystem.writeText(manifest, newer);
  });

  await expect(web.pages.pruneUnchanged(await web.pages.list())).rejects.toThrow(
    "The chat web pages manifest changed before pruning.",
  );
  expect(await web.fileSystem.readText(manifest)).toBe(newer);
  expect(await web.pages.text("candidate")).toBe(page("candidate").text);
});
