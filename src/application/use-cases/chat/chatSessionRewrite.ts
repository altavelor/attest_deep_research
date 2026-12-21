import type { ChatDocumentChange, ChatFileBaseline, ChatRepository } from "@application/ports/chat";
import type { SaveChatInput, SavedChat } from "@core/chat/savedChat";
import { appendJournalEntries, type ChatDiagnosticJournal } from "@core/diagnosticsJournal";
import type { ChatSessionRuntime } from "./ChatSessionRuntime";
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
  preserveStateWithoutCommit?: boolean;
  settle(chatId: string): Promise<void>;
  createRuntime(state: ChatSessionState): ChatSessionRuntime;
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

    let committed: SavedChat | undefined;
    let composer: ComposerBeforeCommit | undefined;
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
        if (change) {
          if (context.preserveStateWithoutCommit) {
            composer = {
              attachments: [...state.attachedContextPaths],
              journal: state.diagnosticJournal,
            };
          }
          committed = (
            await context.repository.commitChatDocument(
              checkedChange(chatId, base, metadata, change),
            )
          ).chat;
        }
        outcome = { ok: true, chat: committed ?? document.chat };
      }
    } catch (error) {
      outcome = { ok: false, error };
    }

    const reloaded = context.isDisposed()
      ? null
      : await rebuildRuntime(context, sessionId, chatId, state, committed, composer);
    if (!outcome.ok) return outcome;
    const chat = !context.isDisposed() && reloaded ? reloaded : outcome.chat;
    if (committed && after) {
      try {
        await after(committed);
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

async function rebuildRuntime(
  context: RewriteContext,
  sessionId: string,
  chatId: string,
  previous: ChatSessionState,
  committed: SavedChat | undefined,
  composer: ComposerBeforeCommit | undefined,
): Promise<SavedChat | null> {
  let chat: SavedChat | null = null;
  if (!context.preserveStateWithoutCommit || committed) {
    try {
      const reloaded = await context.repository.loadChat(chatId);
      if (reloaded && reloaded.id !== chatId) throw invalidChatIdentity();
      chat = reloaded;
    } catch (error) {
      context.logError(error);
    }
  }
  if (committed && (!chat || chat.recoveredFrom === "previous")) chat = committed;
  if (context.isDisposed()) return chat;
  const state = chat ? sessionStateFromSavedChat(sessionId, chat, previous.chatSettings) : previous;
  state.draft = previous.draft;
  if (composer && committed) retainComposerEdits(state, previous, composer);
  context.replaceRuntime(sessionId, context.createRuntime(state));
  context.emit(sessionId, "messages");
  context.emit(sessionId, "status");
  context.emit(sessionId, "sub-agents");
  return chat;
}

interface ComposerBeforeCommit {
  attachments: string[];
  journal: ChatDiagnosticJournal;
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
