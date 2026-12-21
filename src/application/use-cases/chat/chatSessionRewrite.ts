import type { ChatDocumentChange, ChatFileBaseline, ChatRepository } from "@application/ports/chat";
import type { SavedChat } from "@core/chat/savedChat";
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
  persist(sessionId: string): Promise<void>;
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
  if (context.isBusy(sessionId)) return { ok: false, refusal: "run-active" };
  const runtime = context.getRuntime(sessionId);
  if (!runtime) return { ok: false, refusal: "missing" };
  const state = runtime.state;
  const chatId = state.chatId;
  if (chatId === null) return { ok: false, refusal: "unsaved" };

  context.begin(sessionId);
  try {
    await context.persist(sessionId);
    await context.settle(chatId);

    let committed = false;
    let outcome: RewriteOutcome;
    try {
      await runtime.dispose();
      const document = await context.repository.loadChatDocument(chatId);
      if (!document) {
        outcome = { ok: false, refusal: "missing" };
      } else {
        const change = await rewrite(document);
        const chat = change
          ? (await context.repository.commitChatDocument(change)).chat
          : document.chat;
        committed = change !== null;
        outcome = { ok: true, chat };
      }
    } catch (error) {
      outcome = { ok: false, error };
    }

    const reloaded = await rebuildRuntime(context, sessionId, chatId, state);
    if (!outcome.ok) return outcome;
    const chat = reloaded ?? outcome.chat;
    if (committed && after) {
      try {
        await after(chat);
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

async function rebuildRuntime(
  context: RewriteContext,
  sessionId: string,
  chatId: string,
  previous: ChatSessionState,
): Promise<SavedChat | null> {
  let chat: SavedChat | null = null;
  try {
    chat = await context.repository.loadChat(chatId);
  } catch (error) {
    context.logError(error);
  }
  const state = chat
    ? {
        ...sessionStateFromSavedChat(sessionId, chat, previous.chatSettings),
        draft: previous.draft,
      }
    : previous;
  context.replaceRuntime(sessionId, context.createRuntime(state));
  context.emit(sessionId, "messages");
  context.emit(sessionId, "status");
  context.emit(sessionId, "sub-agents");
  return chat;
}
