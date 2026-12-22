import {
  ChatWebCopyDestinationExistsError,
  type ChatRepository,
  type ChatWebPagesStore,
} from "@application/ports";
import { isNonTerminalChatSessionStatus } from "@core/chat/chatSession";
import { forkSaveInput, saveInputOfChat } from "@core/chat/chatFork";
import type { SaveChatInput, SavedChat } from "@core/chat/savedChat";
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
    const { chat: saved } = await context.repository.commitChatDocument({
      chatId: null,
      chat: snapshot.input,
    });
    if (snapshot.chatId !== null && context.webPages) {
      try {
        await context.webPages.copy(snapshot.chatId, saved.id);
      } catch (error) {
        await undoFork(context, saved.id, !(error instanceof ChatWebCopyDestinationExistsError));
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
  if (hasActiveRun(chat)) return { ok: false, refusal: "run-active" };
  const adopted = context.sessionIdOf(source.chatId);
  if (adopted !== undefined) return snapshotOfSession(context, adopted, title);
  if (!chat) return { ok: false, refusal: "missing" };
  if (chat.id !== source.chatId)
    throw new Error("The saved chat ID does not match the fork source.");
  if (!chat.messages.length) return { ok: false, refusal: "empty" };
  return snapshot(context, source.chatId, saveInputOfChat(chat), title);
}

/** Captures a settled session, including a stored active run presented as interrupted after adoption. */
async function snapshotOfSession(
  context: ForkContext,
  sessionId: string,
  title: string,
): Promise<ForkSnapshot> {
  const initial = context.sessionState(sessionId);
  if (!initial) return { ok: false, refusal: "missing" };
  const chatId = initial.chatId;
  if (chatId !== null) {
    await context.settle(chatId);
    if (
      context.sessionState(sessionId)?.status === "interrupted" &&
      hasActiveRun(await context.repository.loadChat(chatId))
    ) {
      return { ok: false, refusal: "run-active" };
    }
  }
  const state = context.sessionState(sessionId);
  if (!state) return { ok: false, refusal: "missing" };
  if (context.isBusy(sessionId)) return { ok: false, refusal: "run-active" };
  if (!state.messages.length) return { ok: false, refusal: "empty" };
  return snapshot(context, state.chatId, context.saveInput(state), title);
}

function hasActiveRun(chat: SavedChat | null): boolean {
  return chat?.lastRun !== undefined && isNonTerminalChatSessionStatus(chat.lastRun.status);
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

async function undoFork(context: ForkContext, chatId: string, deletePages: boolean): Promise<void> {
  try {
    await context.repository.deleteChat(chatId);
  } catch (error) {
    context.logError(error);
  }
  if (!deletePages) return;
  try {
    await context.deleteWebPages(chatId);
  } catch (error) {
    context.logError(error);
  }
}
