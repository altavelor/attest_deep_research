import type { ChatRepository, ChatWebPagesStore } from "@application/ports";
import { forkSaveInput, saveInputOfChat } from "@core/chat/chatFork";
import type { SaveChatInput } from "@core/chat/savedChat";
import type { ChatSessionState } from "./chatSessionTypes";

export type ForkSource = { sessionId: string } | { chatId: string };

export type ForkRefusal = "run-active" | "empty" | "missing";

export type ForkResult =
  | { ok: true; chatId: string }
  | { ok: false; refusal: ForkRefusal }
  | { ok: false; error: unknown };

export interface ForkContext {
  repository: ChatRepository;
  webPages?: ChatWebPagesStore;
  now(): Date;
  sessionIdOf(chatId: string): string | undefined;
  sessionState(sessionId: string): ChatSessionState | undefined;
  isBusy(sessionId: string): boolean;
  saveInput(state: ChatSessionState): SaveChatInput;
  settle(chatId: string): Promise<void>;
  deleteWebPages(chatId: string): Promise<boolean>;
  logError(error: unknown): void;
}

type ForkSnapshot =
  { ok: true; chatId: string | null; input: SaveChatInput } | { ok: false; refusal: ForkRefusal };

export async function forkChatSession(
  context: ForkContext,
  source: ForkSource,
  title: string,
): Promise<ForkResult> {
  try {
    const snapshot = await snapshotOf(context, source, title);
    if (!snapshot.ok) return snapshot;
    const saved = await context.repository.saveChat(snapshot.input);
    if (snapshot.chatId !== null && context.webPages) {
      try {
        await context.webPages.copy(snapshot.chatId, saved.id);
      } catch (error) {
        await undoFork(context, saved.id);
        return { ok: false, error };
      }
    }
    return { ok: true, chatId: saved.id };
  } catch (error) {
    return { ok: false, error };
  }
}

async function snapshotOf(
  context: ForkContext,
  source: ForkSource,
  title: string,
): Promise<ForkSnapshot> {
  if ("sessionId" in source) return snapshotOfSession(context, source.sessionId, title);
  const sessionId = context.sessionIdOf(source.chatId);
  if (sessionId !== undefined) return snapshotOfSession(context, sessionId, title);

  const chat = await context.repository.loadChat(source.chatId);
  const adopted = context.sessionIdOf(source.chatId);
  if (adopted !== undefined) return snapshotOfSession(context, adopted, title);
  if (!chat) return { ok: false, refusal: "missing" };
  if (chat.id !== source.chatId)
    throw new Error("The saved chat ID does not match the fork source.");
  if (!chat.messages.length) return { ok: false, refusal: "empty" };
  return snapshot(context, source.chatId, saveInputOfChat(chat), title);
}

async function snapshotOfSession(
  context: ForkContext,
  sessionId: string,
  title: string,
): Promise<ForkSnapshot> {
  let state = context.sessionState(sessionId);
  if (!state) return { ok: false, refusal: "missing" };
  if (state.chatId !== null) {
    await context.settle(state.chatId);
    state = context.sessionState(sessionId);
    if (!state) return { ok: false, refusal: "missing" };
  }
  if (context.isBusy(sessionId)) return { ok: false, refusal: "run-active" };
  if (!state.messages.length) return { ok: false, refusal: "empty" };
  return snapshot(context, state.chatId, context.saveInput(state), title);
}

function snapshot(
  context: ForkContext,
  chatId: string | null,
  input: SaveChatInput,
  title: string,
): ForkSnapshot {
  return {
    ok: true,
    chatId,
    input: forkSaveInput(input, { title, at: context.now().toISOString() }),
  };
}

async function undoFork(context: ForkContext, chatId: string): Promise<void> {
  try {
    await context.repository.deleteChat(chatId);
  } catch (error) {
    context.logError(error);
  }
  try {
    await context.deleteWebPages(chatId);
  } catch (error) {
    context.logError(error);
  }
}
