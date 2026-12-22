import {
  ChatStorageError,
  type ChatDocumentChange,
  type ChatDocumentCommit,
  type ChatFileBaseline,
  type ChatRepository,
} from "@application/ports/chat";
import { isNonTerminalChatSessionStatus } from "@core/chat/chatSession";
import type { SaveChatInput, SavedChat, SavedChatSettings } from "@core/chat/savedChat";
import { appendJournalEntries, type ChatDiagnosticJournal } from "@core/diagnosticsJournal";
import type { ChatSessionRuntime, ChatSessionWriteSource } from "./ChatSessionRuntime";
import { contentText } from "./chatSaveInput";
import { sessionStateFromSavedChat } from "./chatSessionSnapshots";
import type { ChatSessionChangeKind, ChatSessionState } from "./chatSessionTypes";

export type RewriteRefusal = "run-active" | "unsaved" | "missing";
export type SessionRewrite = (document: {
  chat: SavedChat;
  base: ChatFileBaseline;
}) => Promise<ChatDocumentChange | null> | ChatDocumentChange | null;
export type SessionAfter = (chat: SavedChat) => Promise<void> | void;
export type RewriteOutcome =
  | { ok: true; chat: SavedChat }
  | { ok: false; refusal: RewriteRefusal }
  | { ok: false; error: unknown };

export interface RewriteContext {
  repository: ChatRepository;
  getRuntime(sessionId: string): ChatSessionRuntime | undefined;
  replaceRuntime(sessionId: string, runtime: ChatSessionRuntime): void;
  isBusy(sessionId: string): boolean;
  isDisposed(): boolean;
  persist?(sessionId: string): Promise<void>;
  matchesStored?(state: ChatSessionState, chat: SavedChat): boolean;
  needsRuntime?(sessionId: string): boolean;
  settle(chatId: string): Promise<void>;
  createRuntime(state: ChatSessionState, source?: ChatSessionWriteSource): ChatSessionRuntime;
  begin(sessionId: string): void;
  end(sessionId: string): void;
  emit(sessionId: string, kind: ChatSessionChangeKind): void;
  logError(error: unknown): void;
}

export async function rewriteSession(
  context: RewriteContext,
  sessionId: string,
  rewrite: SessionRewrite,
  after?: SessionAfter,
): Promise<RewriteOutcome> {
  if (context.isDisposed()) return { ok: false, refusal: "missing" };
  if (context.isBusy(sessionId)) return { ok: false, refusal: "run-active" };
  const runtime = context.getRuntime(sessionId);
  if (!runtime) return { ok: false, refusal: "missing" };
  const state = runtime.state;
  const chatId = state.chatId;
  if (chatId === null) return { ok: false, refusal: "unsaved" };

  context.begin(sessionId);
  try {
    await context.persist?.(sessionId);
    await context.settle(chatId);

    if (context.isDisposed()) return { ok: false, refusal: "missing" };

    let verified: VerifiedDocument | undefined;
    let composer: ComposerBeforeCommit | undefined;
    if (context.matchesStored) {
      const checked = await checkBeforeDispose(context, state, chatId, rewrite);
      if ("outcome" in checked) return checked.outcome;
      ({ verified, composer } = checked);
    }

    let committed: ChatDocumentCommit | undefined;
    let outcome: RewriteOutcome;
    try {
      await runtime.dispose();
      if (context.isDisposed()) return { ok: false, refusal: "missing" };
      const document = await context.repository.loadChatDocument(chatId);
      if (context.isDisposed()) return { ok: false, refusal: "missing" };
      if (document && document.chat.id !== chatId) throw invalidChatIdentity();
      if (!document) {
        outcome = { ok: false, refusal: "missing" };
      } else {
        const base = { ...document.base };
        const metadata = { ...document.chat };
        const change = await rewrite(document);
        if (context.isDisposed()) return { ok: false, refusal: "missing" };
        if (context.matchesStored) {
          const checked = verified?.base;
          verified = undefined;
          if (writable(document.chat)) {
            if (
              (checked && sameBaseline(checked, base)) ||
              context.matchesStored(state, document.chat)
            ) {
              verified = { base, chat: document.chat };
            }
            if (change && !verified) throw unsavedConflict();
          }
        }
        if (change) {
          committed = await context.repository.commitChatDocument(
            checkedChange(chatId, base, metadata, change),
          );
        }
        outcome = { ok: true, chat: committed?.chat ?? document.chat };
      }
    } catch (error) {
      outcome = { ok: false, error };
    }

    const reloaded = canRebuild(context, sessionId)
      ? await rebuildRuntime(context, sessionId, chatId, state, {
          verified,
          committed,
          composer,
          outcome,
        })
      : null;
    if (!outcome.ok) return outcome;
    const chat = !context.isDisposed() && reloaded ? reloaded : outcome.chat;
    if (committed && after) {
      try {
        await after(committed.chat);
      } catch (error) {
        context.logError(error);
      }
    }
    return { ok: true, chat };
  } catch (error) {
    return { ok: false, error };
  } finally {
    context.end(sessionId);
  }
}

interface VerifiedDocument {
  base: ChatFileBaseline;
  chat: SavedChat;
}

type Precheck =
  | { outcome: RewriteOutcome }
  | { verified: VerifiedDocument | undefined; composer: ComposerBeforeCommit };

/** Answers a rewrite that would commit nothing while the runtime is intact, so it keeps its writer. */
async function checkBeforeDispose(
  context: RewriteContext,
  state: ChatSessionState,
  chatId: string,
  rewrite: SessionRewrite,
): Promise<Precheck> {
  const composer = composerBeforeCommit(state);
  const document = await context.repository.loadChatDocument(chatId);
  if (context.isDisposed() || !document) return { outcome: { ok: false, refusal: "missing" } };
  if (document.chat.id !== chatId) throw invalidChatIdentity();
  const verified = { base: { ...document.base }, chat: { ...document.chat } };
  const change = await rewrite(document);
  if (context.isDisposed()) return { outcome: { ok: false, refusal: "missing" } };
  if (!change) return { outcome: { ok: true, chat: verified.chat } };
  if (!writable(verified.chat)) return { verified: undefined, composer };
  if (!context.matchesStored?.(state, verified.chat)) throw unsavedConflict();
  return { verified, composer };
}

function sameBaseline(left: ChatFileBaseline, right: ChatFileBaseline): boolean {
  return (
    left.content === right.content &&
    left.subAgents === right.subAgents &&
    left.runState === right.runState
  );
}

function unsavedConflict(): ChatStorageError {
  return new ChatStorageError(
    "document-conflict",
    "The open chat differs from the saved chat. Save or reload it before rolling back.",
  );
}

function checkedChange(
  chatId: string,
  base: ChatFileBaseline,
  original: SavedChat,
  change: ChatDocumentChange,
): ChatDocumentChange {
  if (change.chatId !== chatId || (change.chat?.id !== undefined && change.chat.id !== chatId)) {
    throw new Error("A session rewrite must target the current chat.");
  }
  if (
    change.base?.content !== base.content ||
    change.base.subAgents !== base.subAgents ||
    (change.requireCompleteBaseline && change.base.runState !== base.runState)
  ) {
    throw new Error("A session rewrite must use the loaded chat document baseline.");
  }
  if (!change.chat) return { ...change, base };
  return { ...change, base, chat: changedMetadata(change.chat, original) };
}

function changedMetadata(input: SaveChatInput, original: SavedChat): SaveChatInput {
  const chat = { ...input };
  if (chat.title === original.title) delete chat.title;
  if (chat.unreadCompletion === original.unreadCompletion) delete chat.unreadCompletion;
  if (chat.updatedAt === original.updatedAt) delete chat.updatedAt;
  return chat;
}

function canRebuild(context: RewriteContext, sessionId: string): boolean {
  return !context.isDisposed() || context.needsRuntime?.(sessionId) === true;
}

function writable(chat: SavedChat): boolean {
  return (
    chat.recoveredFrom !== "previous" &&
    chat.subAgents?.status !== "unreadable" &&
    (!chat.lastRun || !isNonTerminalChatSessionStatus(chat.lastRun.status))
  );
}

interface ComposerBeforeCommit {
  attachments: string[];
  settings: SavedChatSettings;
  journal: ChatDiagnosticJournal;
}

function composerBeforeCommit(state: ChatSessionState): ComposerBeforeCommit {
  return {
    attachments: [...state.attachedContextPaths],
    settings: structuredClone(state.chatSettings),
    journal: state.diagnosticJournal,
  };
}

interface RewriteResult {
  verified?: { base: ChatFileBaseline; chat: SavedChat };
  committed?: ChatDocumentCommit;
  composer?: ComposerBeforeCommit;
  outcome: RewriteOutcome;
}

async function rebuildRuntime(
  context: RewriteContext,
  sessionId: string,
  chatId: string,
  previous: ChatSessionState,
  result: RewriteResult,
): Promise<SavedChat | null> {
  const { committed, composer, verified, outcome } = result;
  let chat: SavedChat | null = committed?.chat ?? null;
  let source: ChatSessionWriteSource | undefined;
  if (context.matchesStored) {
    if (committed) {
      source = committed;
      try {
        const document = await context.repository.loadChatDocument(chatId);
        if (document && document.chat.id !== chatId) throw invalidChatIdentity();
        if (document && writable(document.chat)) source = document;
        else source = { error: unavailableWriter() };
      } catch (error) {
        context.logError(error);
      }
      if ("chat" in source) chat = source.chat;
    } else if (verified && (outcome.ok || !("error" in outcome) || !blocksWrites(outcome.error))) {
      source = verified;
    } else {
      source = {
        error:
          !outcome.ok && "error" in outcome && blocksWrites(outcome.error)
            ? outcome.error
            : unavailableWriter(),
      };
    }
  } else {
    try {
      const reloaded = await context.repository.loadChat(chatId);
      if (reloaded && reloaded.id !== chatId) throw invalidChatIdentity();
      if (reloaded && (!committed || reloaded.recoveredFrom !== "previous")) chat = reloaded;
    } catch (error) {
      context.logError(error);
    }
  }

  if (!canRebuild(context, sessionId)) return chat;
  const state = chat
    ? sessionStateFromSavedChat(
        sessionId,
        chat,
        context.matchesStored ? chat.chatSettings : previous.chatSettings,
      )
    : previous;
  state.draft = previous.draft;
  if (composer && committed) retainComposerEdits(state, previous, composer);
  context.replaceRuntime(sessionId, context.createRuntime(state, source));
  context.emit(sessionId, "messages");
  context.emit(sessionId, "status");
  context.emit(sessionId, "sub-agents");
  return chat;
}

function unavailableWriter(): ChatStorageError {
  return new ChatStorageError(
    "document-conflict",
    "The open chat could not be matched to a writable saved version. Reload it before saving.",
  );
}

function blocksWrites(error: unknown): error is ChatStorageError {
  return (
    error instanceof ChatStorageError &&
    (error.code === "document-conflict" ||
      error.code === "unreadable-section" ||
      error.code === "run-active")
  );
}

function retainComposerEdits(
  state: ChatSessionState,
  previous: ChatSessionState,
  before: ComposerBeforeCommit,
): void {
  const removed = new Set(
    before.attachments.filter((path) => !previous.attachedContextPaths.includes(path)),
  );
  const added = previous.attachedContextPaths.filter((path) => !before.attachments.includes(path));
  state.attachedContextPaths = [
    ...new Set([...state.attachedContextPaths.filter((path) => !removed.has(path)), ...added]),
  ];
  const keys = Object.keys({ ...before.settings, ...previous.chatSettings }) as Array<
    keyof SavedChatSettings
  >;
  const changed = keys.filter(
    (key) => contentText(before.settings[key]) !== contentText(previous.chatSettings[key]),
  );
  state.chatSettings = {
    ...state.chatSettings,
    ...Object.fromEntries(changed.map((key) => [key, previous.chatSettings[key]])),
  };
  if (previous.diagnosticJournal !== before.journal) {
    const entries = previous.diagnosticJournal.entries.filter(
      (entry) => !before.journal.entries.includes(entry),
    );
    state.diagnosticJournal = appendJournalEntries(state.diagnosticJournal, entries);
  }
}

function invalidChatIdentity(): Error {
  return new Error("The saved chat ID does not match the current session.");
}
