import { expect, it, vi } from "vitest";
import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";
import { webEvidenceId } from "@application/sources";
import type { ChatRunRequest } from "@application/use-cases/chat";
import {
  createConversationSourceRegistry,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { DEEP_RESEARCH_SCHEMA } from "@core/research/deepResearch";
import { chatInput, DOCUMENT_CHAT_SETTINGS, subAgentSection } from "../support/chatDocuments";
import { createTestSessionManager, gatedResearch } from "../support/chatSessions";
import { page, setupChatWebPages } from "../support/chatWebPages";
import { fakeChatWebPagesStore } from "../support/chatWebPagesFake";
import { pendingResearch } from "../support/deepResearch";
import { retrieved, webSource } from "../support/factories";
import { MemoryFileSystem } from "../support/memoryFileSystem";
import { deferred } from "../support/subAgentSessions";

const forkTime = "2026-12-21T09:00:00.000Z";
const title = "Source (fork)";
const firstMessage = chatInput().messages[0]!;
const newMessage = { ...firstMessage, content: "Newest live message" };
const request: ChatRunRequest = {
  question: newMessage.content,
  chatHistory: [],
  appendQuestion: true,
  contextPaths: [],
  includeActiveFile: false,
  includeContextDiagnostics: false,
  modelLabel: "Model",
};

it("copies a finished live chat and its pages into an independent stored chat", async () => {
  const files = new MemoryFileSystem();
  const repository = new FileChatRepository({ fileSystem: files, folder: "chats" });
  const webPages = fakeChatWebPagesStore();
  const { manager } = createTestSessionManager({
    repository,
    webPages,
    now: () => new Date(forkTime),
    persistDiagnostics: true,
  });
  const webUrl = "https://example.org/one";
  const evidenceId = webEvidenceId(webUrl);
  const webPage = page(evidenceId, { url: webUrl, finalUrl: webUrl });
  const sourceRegistry = registerConversationEvidence(
    createConversationSourceRegistry(),
    [retrieved(evidenceId, webSource(webUrl), webPage.text)],
    forkTime,
  ).registry;
  const diagnosticJournal = {
    entries: [
      { kind: "history.compacted" as const, at: forkTime, automatic: true, compactedCount: 2 },
    ],
    omitted: 0,
  };
  const researchSection = { schema: DEEP_RESEARCH_SCHEMA, active: pendingResearch(), history: [] };
  const lastRun = {
    runId: "source-run",
    startedAt: firstMessage.createdAt,
    status: "completed",
  } as const;
  const saved = await repository.saveChat(
    chatInput({
      title: "Source",
      sourceRegistry,
      diagnosticJournal,
      researchSection,
      lastRun,
      unreadCompletion: true,
    }),
  );
  await repository.setChatFavorite(saved.id, true);
  const document = (await repository.loadChatDocument(saved.id))!;
  const source = (
    await repository.commitChatDocument({
      chatId: saved.id,
      base: document.base,
      subAgents: subAgentSection(),
    })
  ).chat;
  const sourcePath = `chats/${source.id}.json`;
  const sourceFile = await files.readText(sourcePath);
  const { sessionId } = manager.adoptChat(source, DOCUMENT_CHAT_SETTINGS);
  await webPages.open(source.id).save(webPage);

  const fork = await manager.forkChat({ sessionId }, title);
  expect(fork.ok).toBe(true);
  if (!fork.ok) throw fork;
  const { chatId } = fork;
  expect(chatId).not.toBe(source.id);
  expect(manager.getSessionByChatId(chatId)).toBeUndefined();
  const forked = (await repository.loadChat(chatId))!;
  expect(forked).toMatchObject({
    title,
    createdAt: forkTime,
    updatedAt: forkTime,
    messages: source.messages,
    sourceRegistry: source.sourceRegistry,
    deepResearch: source.deepResearch,
    diagnosticJournal: source.diagnosticJournal,
    unreadCompletion: false,
  });
  expect(forked).not.toHaveProperty("lastRun");
  expect(forked).not.toHaveProperty("subAgents");
  expect(forked.isFavorite).not.toBe(true);
  expect((await repository.listChats()).map((row) => row.id)).toEqual(
    expect.arrayContaining([source.id, chatId]),
  );
  expect(await webPages.open(chatId).list()).toEqual(await webPages.open(source.id).list());

  const forkSession = manager.adoptChat(forked, DOCUMENT_CHAT_SETTINGS);
  manager.update(forkSession.sessionId, { messages: [...forked.messages, newMessage] });
  await manager.save(forkSession.sessionId);
  expect(await repository.loadChat(chatId)).toMatchObject({
    title,
    messages: [...source.messages, newMessage],
  });

  await manager.deleteChat(chatId);
  expect(await webPages.open(chatId).get(evidenceId)).toBeUndefined();
  expect(await webPages.open(source.id).text(evidenceId)).toBe(webPage.text);
  expect(await files.readText(sourcePath)).toBe(sourceFile);
});

it("prefers the current live session by chat ID and loads disk when there is no session", async () => {
  const { manager, repository } = createTestSessionManager();
  const source = await repository.saveChat(chatInput());

  const stored = await manager.forkChat({ chatId: source.id }, title);
  if (!stored.ok) throw stored;
  expect((await repository.loadChat(stored.chatId))?.messages).toEqual([firstMessage]);

  const { sessionId } = manager.adoptChat(source, DOCUMENT_CHAT_SETTINGS);
  manager.update(sessionId, { messages: [newMessage] });
  const live = await manager.forkChat({ chatId: source.id }, title);
  if (!live.ok) throw live;
  expect((await repository.loadChat(live.chatId))?.messages).toMatchObject([newMessage]);
  expect((await repository.loadChat(source.id))?.messages).toEqual([firstMessage]);
});

it("removes a failed fork, logs independent undo errors, and returns the original failure", async () => {
  const webPages = fakeChatWebPagesStore();
  const logError = vi.fn();
  const { manager, repository } = createTestSessionManager({ webPages, logError });
  const source = await repository.saveChat(chatInput());
  const sourcePages = webPages.open(source.id);
  const webPage = page("one");
  await sourcePages.save(webPage);
  const copyError = new Error("Copy failed");
  const copy = webPages.copy.bind(webPages);
  const copyPages = vi.spyOn(webPages, "copy").mockImplementation(async (from, to) => {
    await copy(from, to);
    throw copyError;
  });
  const sourceKey = { chatId: source.id };

  await expect(manager.forkChat(sourceKey, title)).resolves.toEqual({
    ok: false,
    error: copyError,
  });
  const removed = copyPages.mock.calls[0]![1];
  expect(await repository.loadChat(removed)).toBeNull();
  expect(await webPages.open(removed).get(webPage.evidenceId)).toBeUndefined();

  const chatDeleteError = new Error("Could not delete stored chat");
  const pageDeleteError = new Error("Could not delete pages");
  vi.spyOn(repository, "deleteChat").mockRejectedValueOnce(chatDeleteError);
  const deletePages = vi.spyOn(webPages, "delete").mockRejectedValueOnce(pageDeleteError);
  await expect(manager.forkChat(sourceKey, title)).resolves.toEqual({
    ok: false,
    error: copyError,
  });
  const orphan = copyPages.mock.calls[1]![1];
  expect(deletePages).toHaveBeenCalledWith(orphan);
  expect(logError.mock.calls).toEqual([[chatDeleteError], [pageDeleteError]]);

  const saveError = new Error("Could not create stored chat");
  vi.spyOn(repository, "commitChatDocument").mockRejectedValueOnce(saveError);
  await expect(manager.forkChat(sourceKey, title)).resolves.toEqual({
    ok: false,
    error: saveError,
  });
  expect(copyPages).toHaveBeenCalledTimes(2);
  expect(deletePages).toHaveBeenCalledTimes(1);

  await manager.deleteAllChats();
  expect(await webPages.open(orphan).get(webPage.evidenceId)).toBeUndefined();
});

it("preserves the original document and pages when a generated fork ID collides", async () => {
  const files = new MemoryFileSystem();
  const repository = new FileChatRepository({
    fileSystem: files,
    folder: "chats",
    createId: () => "chat-1",
  });
  const webPages = fakeChatWebPagesStore();
  const { manager } = createTestSessionManager({ repository, webPages });
  const source = await repository.saveChat(chatInput({ title: "Original" }));
  const path = `chats/${source.id}.json`;
  const before = await files.readText(path);
  const sourcePage = page("keep");
  await webPages.open(source.id).save(sourcePage);

  await expect(manager.forkChat({ chatId: source.id }, title)).resolves.toMatchObject({
    ok: false,
    error: { message: `Chat id collision: ${source.id}` },
  });
  expect(await files.readText(path)).toBe(before);
  expect(await webPages.open(source.id).text(sourcePage.evidenceId)).toBe(sourcePage.text);

  const { sessionId } = manager.adoptChat(source, DOCUMENT_CHAT_SETTINGS);
  const unreadable = "{unreadable";
  await files.writeText(path, unreadable);
  await expect(manager.forkChat({ sessionId }, title)).resolves.toMatchObject({
    ok: false,
    error: { message: `Chat id collision: ${source.id}` },
  });
  expect(await files.readText(path)).toBe(unreadable);
  expect(await webPages.open(source.id).text(sourcePage.evidenceId)).toBe(sourcePage.text);

  await files.remove(path);
  await files.writeText(`${path}.prev`, before);
  await expect(manager.forkChat({ sessionId }, title)).resolves.toMatchObject({
    ok: false,
    error: { message: `Chat id collision: ${source.id}` },
  });
  expect(await files.readText(`${path}.prev`)).toBe(before);
});

it("preserves an existing page folder if its ID collides with a newly saved fork", async () => {
  const { store, fileSystem, pages } = setupChatWebPages();
  const repository = new FileChatRepository({
    fileSystem: new MemoryFileSystem(),
    folder: "chats",
    createId: () => "page-owner",
  });
  const { manager } = createTestSessionManager({ repository, webPages: store });
  const source = await repository.saveChat(chatInput());
  await pages.save(page("source"));
  const ownedPage = page("owned");
  await store.open("page-owner").save(ownedPage);
  const before = fileSystem.filePaths();

  await expect(manager.forkChat({ chatId: source.id }, title)).resolves.toMatchObject({
    ok: false,
    error: { message: "Chat web page destination already exists." },
  });
  expect((await repository.listChats()).map((row) => row.id)).toEqual([source.id]);
  expect(await store.open("page-owner").text(ownedPage.evidenceId)).toBe(ownedPage.text);
  expect(fileSystem.filePaths()).toEqual(before);
});

it("evicts a failed candidate, rejects its queued saves and refuses stale adoption", async () => {
  const webPages = fakeChatWebPagesStore();
  const { manager, repository } = createTestSessionManager({ webPages });
  const source = await repository.saveChat(chatInput());
  const copying = deferred<string>();
  const finishCopy = deferred<void>();
  const error = new Error("Copy failed");
  vi.spyOn(webPages, "copy").mockImplementationOnce(async (_from, to) => {
    copying.resolve(to);
    await finishCopy.promise;
    throw error;
  });
  const fork = manager.forkChat({ chatId: source.id }, title);
  const targetId = await copying.promise;
  const stored = (await repository.loadChat(targetId))!;
  const canOpen = manager.canOpenSavedChat(targetId);
  const adopted = manager.adoptChat(stored, DOCUMENT_CHAT_SETTINGS);
  manager.update(adopted.sessionId, { attachedContextPaths: ["Queued.md"] });
  const save = expect(manager.save(adopted.sessionId)).rejects.toMatchObject({
    code: "chat-missing",
    message: "The chat fork did not finish.",
  });

  finishCopy.resolve();
  await expect(fork).resolves.toEqual({ ok: false, error });
  await save;
  await expect(canOpen).resolves.toBe(false);
  expect(await repository.loadChat(targetId)).toBeNull();
  expect(manager.getSession(adopted.sessionId)).toBeUndefined();
  expect(() => manager.adoptChat(stored, DOCUMENT_CHAT_SETTINGS)).toThrow(
    "The chat fork did not finish.",
  );
});

it("refuses a history fork during publication of a first run", async () => {
  const research = gatedResearch();
  const { manager, repository } = createTestSessionManager({
    createResearchService: research.service,
  });
  const session = manager.createSession(DOCUMENT_CHAT_SETTINGS);
  const published = deferred<string>();
  const finishCommit = deferred<void>();
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    const result = await commit(change);
    published.resolve(result.chat.id);
    await finishCommit.promise;
    return result;
  });

  const start = manager.start(session.sessionId, request);
  const chatId = await published.promise;
  expect(manager.getSessionByChatId(chatId)).toBeUndefined();
  const historyFork = await manager.forkChat({ chatId }, title);
  const publishedChat = (await repository.loadChat(chatId))!;
  const adopted = manager.adoptChat(publishedChat, DOCUMENT_CHAT_SETTINGS);
  const liveFork = await manager.forkChat({ sessionId: adopted.sessionId }, title);
  finishCommit.resolve();
  await start;
  await manager.dispose();
  expect(historyFork).toEqual({ ok: false, refusal: "run-active" });
  expect(liveFork).toEqual({ ok: false, refusal: "run-active" });
  expect((await repository.listChats()).map((row) => row.id)).toEqual([chatId]);
});

it("undoes the stored fork when unload aborts a real page copy", async () => {
  const { store, fileSystem, pages } = setupChatWebPages();
  const { manager, repository } = createTestSessionManager({ webPages: store });
  const source = await repository.saveChat(chatInput());
  const sourcePage = page("kept");
  await pages.save(sourcePage);
  const sourcePaths = fileSystem.filePaths();
  const copying = deferred<void>();
  const finishCopy = deferred<void>();
  const writeBinary = fileSystem.writeBinary.bind(fileSystem);
  vi.spyOn(fileSystem, "writeBinary").mockImplementationOnce(async (path, bytes) => {
    await writeBinary(path, bytes);
    copying.resolve();
    await finishCopy.promise;
  });
  const fork = manager.forkChat({ chatId: source.id }, title);
  await copying.promise;

  const disposeSessions = manager.dispose();
  const disposePages = store.dispose();
  finishCopy.resolve();
  await Promise.all([disposeSessions, disposePages]);
  await expect(fork).resolves.toMatchObject({ ok: false, error: { name: "AbortError" } });
  expect((await repository.listChats()).map((row) => row.id)).toEqual([source.id]);
  expect(fileSystem.filePaths()).toEqual(sourcePaths);
});

it("fences run, rollback and deletion of either chat while a fork copies pages", async () => {
  const webPages = fakeChatWebPagesStore();
  const { manager, repository } = createTestSessionManager({ webPages });
  const source = await repository.saveChat(chatInput());
  const { sessionId } = manager.adoptChat(source, DOCUMENT_CHAT_SETTINGS);
  const unrelated = await repository.saveChat(chatInput({ id: "unrelated" }));
  const duringSave = deferred<string>();
  const finishSave = deferred<void>();
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    const committed = await commit(change);
    duringSave.resolve(committed.chat.id);
    await finishSave.promise;
    return committed;
  });
  const duringCopy = deferred<void>();
  const finishCopy = deferred<void>();
  const copy = webPages.copy.bind(webPages);
  vi.spyOn(webPages, "copy").mockImplementationOnce(async (from, to) => {
    duringCopy.resolve();
    await finishCopy.promise;
    await copy(from, to);
  });
  const fork = manager.forkChat({ chatId: source.id }, title);
  const chatId = await duringSave.promise;
  const destination = manager.adoptChat(
    (await repository.loadChat(chatId))!,
    DOCUMENT_CHAT_SETTINGS,
  );
  const canOpen = manager.canOpenSavedChat(chatId);
  const opened = vi.fn();
  void canOpen.then(opened);
  const canDeleteUnrelated = manager.canDeleteChat(unrelated.id);
  const deleteUnrelated = manager.deleteChat(unrelated.id);
  const earlyStart = manager.start(destination.sessionId, request);
  const earlyRollback = manager.rollbackLastTurn(destination.sessionId);
  const earlyDelete = expect(manager.deleteChat(chatId)).rejects.toThrow("cannot be deleted");
  finishSave.resolve();
  await duringCopy.promise;
  expect(canDeleteUnrelated).toBe(true);
  await expect(deleteUnrelated).resolves.toEqual({ pagesKept: false });
  await expect(earlyStart).resolves.toEqual({ started: false });
  await expect(earlyRollback).resolves.toEqual({ ok: false, refusal: "run-active" });
  await earlyDelete;
  expect(opened).not.toHaveBeenCalled();

  for (const [id, liveId] of [
    [source.id, sessionId],
    [chatId, destination.sessionId],
  ] as const) {
    await expect(manager.start(liveId, request)).resolves.toEqual({ started: false });
    await expect(manager.rollbackLastTurn(liveId)).resolves.toEqual({
      ok: false,
      refusal: "run-active",
    });
    await expect(
      manager.editResearchPlan(liveId, {
        researchId: "research",
        decisionId: "decision",
        expectedRevision: 1,
        branches: [],
      }),
    ).resolves.toEqual({
      ok: false,
      message: "The plan cannot be edited while a chat fork is being saved.",
    });
    await expect(manager.deleteChat(id)).rejects.toThrow("cannot be deleted");
  }
  manager.update(destination.sessionId, { attachedContextPaths: ["Queued.md"] });
  const saveDraft = manager.save(destination.sessionId);
  expect((await repository.loadChat(chatId))?.attachedContextPaths).toEqual([]);
  finishCopy.resolve();
  await expect(fork).resolves.toEqual({ ok: true, chatId });
  await expect(canOpen).resolves.toBe(true);
  await saveDraft;
  expect((await repository.loadChat(chatId))?.attachedContextPaths).toEqual(["Queued.md"]);
  expect(manager.canDeleteChat(source.id)).toBe(true);
  expect(manager.canDeleteChat(chatId)).toBe(true);
});
