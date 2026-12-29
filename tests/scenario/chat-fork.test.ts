import { expect, it, vi } from "vitest";
import { FileAttachedFileStore } from "@adapters/filesystem/FileAttachedFileStore";
import { FileChatFilesLifecycle } from "@adapters/filesystem/FileChatFilesLifecycle";
import { FileChatImageStore } from "@adapters/filesystem/FileChatImageStore";
import { FileChatRepository } from "@adapters/filesystem/FileChatRepository";
import { webEvidenceId } from "@application/sources";
import type { ChatRunRequest } from "@application/use-cases/chat";
import {
  createConversationSourceRegistry,
  registerConversationEvidence,
} from "@core/chat/sourceRegistry";
import { attachedFilePath } from "@core/chat/attachedFile";
import { DEEP_RESEARCH_SCHEMA } from "@core/research/deepResearch";
import { chatInput, DOCUMENT_CHAT_SETTINGS, subAgentSection } from "../support/chatDocuments";
import { createTestSessionManager, gatedResearch } from "../support/chatSessions";
import { page, setupChatWebPages } from "../support/chatWebPages";
import { fakeChatWebPagesStore } from "../support/chatWebPagesFake";
import { pendingResearch } from "../support/deepResearch";
import { retrieved, webSource } from "../support/factories";
import { settle } from "../support/async";
import { pngBytes } from "../support/imageBytes";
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

it("copies a finished live chat and its pages, pictures and files into an independent stored chat", async () => {
  const files = new MemoryFileSystem();
  const repository = new FileChatRepository({ fileSystem: files, folder: "chats" });
  const webPages = fakeChatWebPagesStore();
  const images = new FileChatImageStore({ fileSystem: files });
  const attachments = new FileAttachedFileStore({ fileSystem: files });
  const { manager } = createTestSessionManager({
    repository,
    webPages,
    now: () => new Date(forkTime),
    persistDiagnostics: true,
    chatFiles: new FileChatFilesLifecycle({ images, files: attachments }),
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
  const picture = pngBytes(1, 1);
  const bytes = Uint8Array.of(42);
  const path = attachedFilePath({ id: "notes", name: "notes.txt" });
  const saved = await repository.saveChat(
    chatInput({
      title: "Source",
      messages: [
        {
          ...firstMessage,
          contextPaths: [path],
          attachments: [
            {
              id: "picture",
              chatImage: "picture",
              mimeType: "image/png",
              name: "picture.png",
              width: 1,
              height: 1,
              bytes: picture.byteLength,
            },
          ],
        },
      ],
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
  const owner = { kind: "chat", id: source.id } as const;
  await images.save(owner, "picture", picture, "image/png");
  await attachments.save(owner, "notes", "notes.txt", bytes);
  const sourcePath = `chats/${source.id}.json`;
  const sourceFile = await files.readText(sourcePath);
  const { sessionId } = manager.adoptChat(source, DOCUMENT_CHAT_SETTINGS);
  await webPages.open(source.id).save(webPage);

  const fork = await manager.forkChat({ sessionId }, title);
  expect(fork.ok).toBe(true);
  if (!fork.ok) throw fork;
  const { chatId } = fork;
  const forkOwner = { kind: "chat", id: chatId } as const;
  expect(await images.read(forkOwner, "picture")).toMatchObject({ bytes: picture });
  expect(await attachments.read(forkOwner, "notes")).toMatchObject({ bytes, name: "notes.txt" });
  expect(chatId).not.toBe(source.id);
  expect(manager.getSessionByChatId(chatId)).toBeUndefined();
  const forked = (await repository.loadChat(chatId))!;
  expect(forked).toMatchObject({
    title,
    forkedFromChatId: source.id,
    createdAt: forkTime,
    updatedAt: forkTime,
    messages: source.messages,
    sourceRegistry: source.sourceRegistry,
    deepResearch: source.deepResearch,
    diagnosticJournal: source.diagnosticJournal,
    unreadCompletion: false,
  });
  expect(forked.forkedAtTimelineSequence).toBeGreaterThan(0);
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
    forkedFromChatId: source.id,
    forkedAtTimelineSequence: forked.forkedAtTimelineSequence,
    messages: [...source.messages, newMessage],
  });

  await manager.deleteChat(chatId);
  expect(await images.read(forkOwner, "picture")).toBeUndefined();
  expect(await attachments.read(forkOwner, "notes")).toBeUndefined();
  expect(await images.read(owner, "picture")).toMatchObject({ bytes: picture });
  expect(await attachments.read(owner, "notes")).toMatchObject({ bytes });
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

it("leaves no chat, pages or files behind a failed copy or commit, and only logs a failed cleanup", async () => {
  const webPages = fakeChatWebPagesStore();
  const logError = vi.fn();
  const fileSystem = new MemoryFileSystem();
  const images = new FileChatImageStore({ fileSystem });
  const files = new FileAttachedFileStore({ fileSystem });
  const { manager, repository } = createTestSessionManager({
    webPages,
    logError,
    chatFiles: new FileChatFilesLifecycle({ images, files }),
  });
  const source = await repository.saveChat(chatInput());
  await files.save({ kind: "chat", id: source.id }, "notes", "notes.txt", Uint8Array.of(42));
  const sourcePages = webPages.open(source.id);
  const webPage = page("one");
  await sourcePages.save(webPage);
  const copyError = new Error("Copy failed");
  const copy = webPages.copy.bind(webPages);
  const copyPages = vi.spyOn(webPages, "copy").mockRejectedValueOnce(copyError);
  const sourceKey = { chatId: source.id };

  await expect(manager.forkChat(sourceKey, title)).resolves.toEqual({
    ok: false,
    error: copyError,
  });
  const removed = copyPages.mock.calls[0]![1];
  expect(await repository.loadChat(removed)).toBeNull();
  expect(await files.read({ kind: "chat", id: removed }, "notes")).toBeUndefined();
  expect(await webPages.open(removed).get(webPage.evidenceId)).toBeUndefined();

  const saveError = new Error("Could not create stored chat");
  const commit = vi.spyOn(repository, "commitChatDocument");
  const pageDeleteError = new Error("Could not delete pages");
  const deletePages = vi.spyOn(webPages, "delete").mockRejectedValueOnce(pageDeleteError);
  commit.mockRejectedValueOnce(saveError);
  await expect(manager.forkChat(sourceKey, title)).resolves.toEqual({
    ok: false,
    error: saveError,
  });
  const orphan = copyPages.mock.calls[1]![1];
  expect(deletePages).toHaveBeenCalledWith(orphan);
  expect(logError.mock.calls).toEqual([[pageDeleteError]]);

  copyPages.mockImplementation(copy);
  deletePages.mockRejectedValueOnce(pageDeleteError);
  commit.mockImplementationOnce(async ({ chat }) => {
    await files.save({ kind: "chat", id: chat!.id! }, "external", "external.txt", Uint8Array.of(1));
    throw saveError;
  });
  await expect(manager.forkChat(sourceKey, title)).resolves.toEqual({
    ok: false,
    error: saveError,
  });
  const uncommitted = copyPages.mock.calls[2]![1];
  expect(await files.read({ kind: "chat", id: uncommitted }, "notes")).toBeUndefined();
  expect(await files.read({ kind: "chat", id: uncommitted }, "external")).toBeDefined();
  expect(await webPages.open(uncommitted).get(webPage.evidenceId)).toBeDefined();
  expect((await repository.listChats()).map((row) => row.id)).toEqual([source.id]);

  await manager.deleteAllChats();
  expect(await webPages.open(orphan).get(webPage.evidenceId)).toBeUndefined();
  expect(await webPages.open(uncommitted).get(webPage.evidenceId)).toBeUndefined();
  expect(await files.read({ kind: "chat", id: uncommitted }, "external")).toBeDefined();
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
  const sourceManifest = before.find((path) => path.endsWith("/chat-1/pages.json"))!;
  await fileSystem.writeText(sourceManifest.replace("/pages.json", "/.pending/journal.json"), "{}");
  await expect(manager.forkChat({ chatId: source.id }, title)).resolves.toMatchObject({
    ok: false,
  });
  expect(await store.open("page-owner").text(ownedPage.evidenceId)).toBe(ownedPage.text);
});

it("copies the session that owns the chat, not a duplicate adopted during its first run", async () => {
  const research = gatedResearch();
  const { manager, repository } = createTestSessionManager({
    createResearchService: research.service,
  });
  const owner = manager.createSession(DOCUMENT_CHAT_SETTINGS);
  const published = deferred<string>();
  const finishCommit = deferred<void>();
  const commit = repository.commitChatDocument.bind(repository);
  vi.spyOn(repository, "commitChatDocument").mockImplementationOnce(async (change) => {
    const result = await commit(change);
    published.resolve(result.chat.id);
    await finishCommit.promise;
    return result;
  });

  const start = manager.start(owner.sessionId, request);
  const chatId = await published.promise;
  const duplicate = manager.adoptChat((await repository.loadChat(chatId))!, DOCUMENT_CHAT_SETTINGS);
  finishCommit.resolve();
  await start;
  research.end(0);
  await settle();
  manager.update(owner.sessionId, { attachedContextPaths: ["Owner.md"] });

  const fork = await manager.forkChat({ sessionId: duplicate.sessionId }, title);
  if (!fork.ok) throw fork;
  expect((await repository.loadChat(fork.chatId))?.attachedContextPaths).toEqual(["Owner.md"]);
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

it("publishes the fork only after its pages, fencing the source chat until then", async () => {
  const webPages = fakeChatWebPagesStore();
  const { manager, repository } = createTestSessionManager({ webPages });
  const source = await repository.saveChat(chatInput());
  const { sessionId } = manager.adoptChat(source, DOCUMENT_CHAT_SETTINGS);
  const unrelated = await repository.saveChat(chatInput({ id: "unrelated" }));
  const copying = deferred<void>();
  const finishCopy = deferred<void>();
  const copy = webPages.copy.bind(webPages);
  vi.spyOn(webPages, "copy").mockImplementationOnce(async (from, to) => {
    copying.resolve();
    await finishCopy.promise;
    return copy(from, to);
  });
  const fork = manager.forkChat({ chatId: source.id }, title);
  await copying.promise;

  expect((await repository.listChats()).map((row) => row.id).sort()).toEqual(
    [source.id, unrelated.id].sort(),
  );
  await expect(manager.forkChat({ sessionId }, title)).resolves.toEqual({
    ok: false,
    refusal: "run-active",
  });
  await expect(manager.start(sessionId, request)).resolves.toMatchObject({
    started: false,
    error: { message: "The chat is being forked." },
  });
  await expect(manager.rollbackLastTurn(sessionId)).resolves.toEqual({
    ok: false,
    refusal: "run-active",
  });
  await expect(
    manager.editResearchPlan(sessionId, {
      researchId: "research",
      decisionId: "decision",
      expectedRevision: 1,
      branches: [],
    }),
  ).resolves.toEqual({
    ok: false,
    message: "The plan cannot be edited while a chat fork is being saved.",
  });
  await expect(manager.deleteChat(source.id)).rejects.toThrow("cannot be deleted");
  await expect(manager.deleteChat(unrelated.id)).resolves.toEqual({ pagesKept: false });

  finishCopy.resolve();
  const result = await fork;
  if (!result.ok) throw result;
  expect((await repository.listChats()).map((row) => row.id).sort()).toEqual(
    [source.id, result.chatId].sort(),
  );
  expect(manager.canDeleteChat(source.id)).toBe(true);
});

it("refuses a fork if a captured disk attachment is detached while it is copying", async () => {
  const webPages = fakeChatWebPagesStore();
  const { manager, repository } = createTestSessionManager({ webPages });
  const path = attachedFilePath({ id: "notes", name: "notes.txt" });
  const saved = await repository.saveChat(chatInput({ attachedContextPaths: [path] }));
  const { sessionId } = manager.adoptChat(saved, DOCUMENT_CHAT_SETTINGS);
  const copying = deferred<void>();
  const finish = deferred<void>();
  vi.spyOn(webPages, "copy").mockImplementationOnce(async () => {
    copying.resolve();
    await finish.promise;
    return { created: false };
  });

  const fork = manager.forkChat({ sessionId }, title);
  await copying.promise;
  manager.update(sessionId, { attachedContextPaths: [] });
  finish.resolve();

  await expect(fork).resolves.toMatchObject({
    ok: false,
    error: { message: "The attached files changed while the chat was being forked." },
  });
  expect((await repository.listChats()).map(({ id }) => id)).toEqual([saved.id]);
});
