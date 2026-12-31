import {
  ChatStorageError,
  type ChatDocumentChange,
  type ChatDocumentCommit,
  type ChatFileBaseline,
  type ChatRepository,
  type FileSystemPort,
} from "@application/ports";
import { vaultBasename } from "@shared";
import {
  CHAT_SCHEMA_VERSION,
  SaveChatInput,
  SavedChat,
  SavedChatSummary,
  inferChatTitle,
  isSafeChatId,
  normalizeTitle,
  readForkedFromChatId,
} from "@core/chat/savedChat";
import { parseTimelineSequence } from "@core/chat/subAgentTimeline";
import { createConversationSourceRegistry } from "@core/chat/sourceRegistry";
import {
  isNonTerminalChatSessionStatus,
  isTerminalChatSessionStatus,
  type SavedChatRunState,
} from "@core/chat/chatSession";
import { validateSubAgentState, type SubAgentStateSnapshot } from "@core/research";
import {
  baselineOf,
  encodeChatDocument,
  withChatSections,
  withResearchSection,
  withSubAgentSection,
  type ChatDocument,
} from "./chatDocumentCodec";
import { ChatFileStore, type CurrentChatDocument } from "./chatFileStore";
import { chatSummaryCacheOf, type ChatSummaryCache } from "./chatSummaryCache";

export interface FileChatRepositoryOptions {
  fileSystem: FileSystemPort;
  folder: string;
  now?: () => Date;
  createId?: () => string;
}

/**
 * Stores each chat as one compact JSON file holding the chat and its optional
 * sub-agent section. Every mutation of a file runs in one queue shared by all
 * instances, replaces the file atomically and preserves the fields it does not own.
 */
export class FileChatRepository implements ChatRepository {
  private static readonly mutationQueues = new Map<string, Promise<void>>();
  private readonly fileSystem: FileSystemPort;
  private readonly folder: string;
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly files: ChatFileStore;
  private readonly summaries: ChatSummaryCache;

  constructor(options: FileChatRepositoryOptions) {
    this.fileSystem = options.fileSystem;
    this.folder = options.folder;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? createChatId;
    this.files = new ChatFileStore(options.fileSystem, options.folder);
    this.summaries = chatSummaryCacheOf(options.fileSystem);
  }

  async listChats(): Promise<SavedChatSummary[]> {
    await this.fileSystem.createFolder(this.folder);
    const files = (await this.fileSystem.list(this.folder))
      .filter((entry) => entry.kind === "file" && entry.name.endsWith(".json"))
      .map((entry) => vaultBasename(entry.name, ".json"))
      .filter(isSafeChatId);
    const summaries: SavedChatSummary[] = [];
    const listed = new Set<string>();

    for (const id of files) {
      const path = this.files.mainPath(id);
      listed.add(path);
      const stat = await this.fileSystem.stat(path);
      const stamp = stat ? `${stat.modifiedTime}:${stat.size}` : null;
      let summary = this.summaries.recall(path, stamp);
      if (summary === undefined) {
        const began = this.summaries.begin();
        const chat = (await this.files.readCurrent(id))?.document.chat;
        summary = chat ? summarizeChat(chat) : null;
        this.summaries.remember(path, stamp, summary, began);
      }
      if (summary) summaries.push(summary);
    }
    this.summaries.retain(listed);

    return summaries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /** Tells whether the file of a chat exists, whether or not it can be read. */
  async chatFileExists(id: string): Promise<boolean> {
    assertSafeChatId(id);
    return this.fileSystem.exists(this.files.mainPath(id));
  }

  async loadChat(id: string): Promise<SavedChat | null> {
    return (await this.loadChatDocument(id))?.chat ?? null;
  }

  async loadChatDocument(id: string): Promise<{ chat: SavedChat; base: ChatFileBaseline } | null> {
    assertSafeChatId(id);
    return this.mutateChat(id, async () => {
      await this.fileSystem.createFolder(this.folder);
      await this.files.recoverOrphanTemp(id);
      const current = await this.files.readCurrent(id);
      if (!current) return null;
      const { chat, base } = current.document;
      assertChatIdentity(id, chat);
      return { chat: current.recovered ? { ...chat, recoveredFrom: "previous" } : chat, base };
    });
  }

  async saveChat(input: SaveChatInput): Promise<SavedChat> {
    const id = input.id ?? this.createId();
    assertSafeChatId(id);
    return this.mutateChat(id, async () => {
      await this.fileSystem.createFolder(this.folder);
      await this.files.recoverOrphanTemp(id);
      const current = await this.files.readCurrent(id);
      return (await this.write(id, current, input, undefined)).chat;
    });
  }

  reserveChatId(): string {
    return this.createId();
  }

  async commitChatDocument(change: ChatDocumentChange): Promise<ChatDocumentCommit> {
    const creating = change.chatId === null;
    if (creating ? !change.chat || change.base : !change.base) {
      throw new Error("A chat document commit needs a baseline unless it creates the chat.");
    }
    const id = change.chatId ?? change.chat?.id ?? this.createId();
    assertSafeChatId(id);
    return this.mutateChat(id, async () => {
      await this.fileSystem.createFolder(this.folder);
      if (creating && (await this.files.hasGeneration(id))) {
        throw new Error(`Chat id collision: ${id}`);
      }
      if (!creating) await this.files.recoverOrphanTemp(id);
      const current = creating ? null : await this.files.readCurrent(id);
      if (!creating && !current) {
        throw new ChatStorageError("chat-missing", "The chat file no longer exists.");
      }
      if (current && change.base) {
        assertChatIdentity(id, current.document.chat);
        if (
          change.requireCompleteBaseline &&
          (current.recovered || current.document.chat.subAgents?.status === "unreadable")
        ) {
          throw new ChatStorageError(
            "unreadable-section",
            "The saved chat could not be read in full and was left unchanged.",
          );
        }
        const run = current.document.chat.lastRun;
        if (change.requireCompleteBaseline && run && isNonTerminalChatSessionStatus(run.status)) {
          throw new ChatStorageError("run-active", "The saved chat has an active run.");
        }
        assertBaseline(current.document, change);
      }
      if (change.subAgents) assertWritableSection(id, current, change.subAgents);
      return this.write(id, current, change.chat, change.subAgents, change.base);
    });
  }

  async renameChat(id: string, title: string): Promise<SavedChat | null> {
    return this.patchChat(id, (existing) => ({
      ...existing,
      title: normalizeTitle(title),
      updatedAt: this.now().toISOString(),
    }));
  }

  async setChatFavorite(id: string, isFavorite: boolean): Promise<SavedChat | null> {
    return this.patchChat(id, (existing) => ({ ...existing, isFavorite }));
  }

  async setChatUnreadCompletion(id: string, unreadCompletion: boolean): Promise<SavedChat | null> {
    return this.patchChat(id, (existing) => ({ ...existing, unreadCompletion }));
  }

  async setChatRunState(id: string, lastRun: SavedChatRunState): Promise<SavedChat | null> {
    return this.patchChat(id, (existing) => ({ ...existing, lastRun }));
  }

  async deleteChat(id: string): Promise<void> {
    assertSafeChatId(id);
    await this.mutateChat(id, () => this.files.remove(id));
  }

  /** Rewrites chat metadata on the fresh file without a baseline check and without touching other sections. */
  private async patchChat(
    id: string,
    patch: (existing: SavedChat) => SavedChat,
  ): Promise<SavedChat | null> {
    assertSafeChatId(id);
    return this.mutateChat(id, async () => {
      await this.fileSystem.createFolder(this.folder);
      await this.files.recoverOrphanTemp(id);
      const current = await this.files.readCurrent(id);
      if (!current || current.recovered) return null;
      const chat = patch(current.document.chat);
      const sections = withChatSections(current.document.sections, chat);
      const document = {
        text: encodeChatDocument(sections),
        sections,
        chat,
        base: baselineOf(chat, sections),
      };
      await this.files.replace(id, document.text, null);
      this.files.remember(id, document);
      return chat;
    });
  }

  private async write(
    id: string,
    current: CurrentChatDocument | null,
    input: SaveChatInput | undefined,
    subAgents: SubAgentStateSnapshot | undefined,
    base?: ChatFileBaseline,
  ): Promise<ChatDocumentCommit> {
    const existing = current?.document;
    let chat = input ? this.buildChat(id, input, existing?.chat) : existing!.chat;
    let sections = withChatSections(existing?.sections ?? new Map<string, string>(), chat);
    if (input?.researchSection) {
      if (existing?.chat.deepResearch?.status === "unreadable") {
        throw new ChatStorageError(
          "unreadable-section",
          "The saved research state of this chat is unreadable and was left unchanged.",
        );
      }
      sections = withResearchSection(sections, input.researchSection);
      chat = { ...chat, deepResearch: { status: "ready", section: input.researchSection } };
    }
    if (subAgents) {
      sections = withSubAgentSection(sections, subAgents);
      chat = { ...chat, subAgents: { status: "ready", snapshot: subAgents } };
    }
    const text = encodeChatDocument(sections);
    const fresh = baselineOf(chat, sections);
    const document: ChatDocument = { text, sections, chat, base: fresh };
    const written = current?.recovered !== false || existing?.text !== text;
    if (written) {
      const keepPrevious =
        current?.recovered === false &&
        input?.lastRun &&
        isTerminalChatSessionStatus(input.lastRun.status);
      await this.files.replace(id, text, keepPrevious ? existing!.text : null);
    }
    this.files.remember(id, document);
    return {
      chat,
      base: {
        content: input || !base ? fresh.content : base.content,
        subAgents: subAgents || !base ? fresh.subAgents : base.subAgents,
        runState: fresh.runState,
      },
      subAgentRevision: subAgents?.revision ?? null,
      written,
    };
  }

  private buildChat(id: string, input: SaveChatInput, existing: SavedChat | undefined): SavedChat {
    const now = this.now().toISOString();
    const lastRun = input.lastRun === undefined ? existing?.lastRun : input.lastRun;
    const diagnosticJournal = input.diagnosticJournal ?? existing?.diagnosticJournal;
    const forkedFromChatId = existing
      ? existing.forkedFromChatId
      : readForkedFromChatId(input.forkedFromChatId, id);
    const forkedAtTimelineSequence = parseTimelineSequence(
      existing?.forkedAtTimelineSequence ?? input.forkedAtTimelineSequence,
    );
    return {
      schemaVersion: CHAT_SCHEMA_VERSION,
      id,
      title: normalizeTitle(input.title ?? existing?.title ?? inferChatTitle(input.messages)),
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
      messages: input.messages,
      lastAnswer: input.lastAnswer,
      attachedContextPaths: [...input.attachedContextPaths],
      chatSettings: input.chatSettings,
      sourceRegistry:
        input.sourceRegistry ?? existing?.sourceRegistry ?? createConversationSourceRegistry(),
      unreadCompletion: input.unreadCompletion ?? existing?.unreadCompletion ?? false,
      isFavorite: existing?.isFavorite === true,
      ...(lastRun ? { lastRun } : {}),
      ...(forkedFromChatId ? { forkedFromChatId } : {}),
      ...(forkedFromChatId && forkedAtTimelineSequence ? { forkedAtTimelineSequence } : {}),
      subAgentDispatches: input.subAgentDispatches ?? existing?.subAgentDispatches ?? [],
      subAgentNotices: input.subAgentNotices ?? existing?.subAgentNotices ?? [],
      timelineSequence: input.timelineSequence ?? existing?.timelineSequence ?? 0,
      ...(diagnosticJournal ? { diagnosticJournal } : {}),
      ...(existing?.subAgents ? { subAgents: existing.subAgents } : {}),
      ...(existing?.deepResearch ? { deepResearch: existing.deepResearch } : {}),
    };
  }

  private async mutateChat<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const path = this.files.mainPath(id);
    const invalidate = () => this.summaries.invalidate(path);
    const previous = FileChatRepository.mutationQueues.get(path) ?? Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(operation)
      .finally(invalidate);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    FileChatRepository.mutationQueues.set(path, settled);

    try {
      return await result;
    } finally {
      if (FileChatRepository.mutationQueues.get(path) === settled) {
        FileChatRepository.mutationQueues.delete(path);
      }
    }
  }
}

function summarizeChat(chat: SavedChat): SavedChatSummary {
  return {
    id: chat.id,
    title: chat.title,
    updatedAt: chat.updatedAt,
    messageCount: chat.messages.filter((message) => message.kind !== "compact-summary").length,
    isFavorite: chat.isFavorite === true,
    unreadCompletion: chat.unreadCompletion === true,
    ...(chat.lastRun ? { lastRun: chat.lastRun } : {}),
    ...(chat.deepResearch?.status === "ready" && chat.deepResearch.section.active?.pending
      ? { requiresUserAction: true }
      : {}),
  };
}

function assertChatIdentity(id: string, chat: SavedChat): void {
  if (chat.id !== id) {
    throw new ChatStorageError(
      "unreadable-section",
      "The saved chat ID does not match its filename.",
    );
  }
}

function assertBaseline(document: ChatDocument, change: ChatDocumentChange): void {
  const base = change.base!;
  if (
    ((change.chat || change.requireCompleteBaseline) && document.base.content !== base.content) ||
    ((change.subAgents || change.requireCompleteBaseline) &&
      document.base.subAgents !== base.subAgents) ||
    (change.requireCompleteBaseline && document.base.runState !== base.runState)
  ) {
    throw new ChatStorageError(
      "document-conflict",
      "The chat file was changed outside this window; reload it or keep this chat.",
    );
  }
}

function assertWritableSection(
  id: string,
  current: CurrentChatDocument | null,
  snapshot: SubAgentStateSnapshot,
): void {
  const section = current?.document.chat.subAgents;
  if (current?.recovered || section?.status === "unreadable") {
    throw new ChatStorageError(
      "unreadable-section",
      "The saved sub-agent state of this chat is unreadable and was left unchanged.",
    );
  }
  const validation = validateSubAgentState(snapshot);
  if (!validation.ok || snapshot.chatId !== id) {
    throw new ChatStorageError(
      "invalid-snapshot",
      `Sub-agent state was not saved: ${validation.ok ? "it belongs to another chat." : validation.message}`,
    );
  }
  if (section && section.snapshot.revision > snapshot.revision) {
    throw new ChatStorageError(
      "document-conflict",
      "A newer sub-agent state is already saved for this chat.",
    );
  }
}

function createChatId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `chat-${Date.now().toString(36)}-${random}`;
}

function assertSafeChatId(id: string): void {
  if (!isSafeChatId(id)) {
    throw new Error(`Unsafe chat id: ${id}`);
  }
}
