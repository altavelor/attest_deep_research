import {
  type ChatFilesLifecycle,
  type ChatImageOwner,
  type ChatRepository,
  type ChatWebPagesStore,
} from "@application/ports";
import { isAttachedFilePath } from "@core/chat/attachedFile";
import { isNonTerminalChatSessionStatus } from "@core/chat/chatSession";
import { forkSaveInput, saveInputOfChat } from "@core/chat/chatFork";
import type { SaveChatInput, SavedChat } from "@core/chat/savedChat";
import { normalizeSubAgentTimeline } from "@core/chat/subAgentTimeline";
import { sessionImageOwner } from "./chatImageLifecycle";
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
  chatFiles?: ChatFilesLifecycle;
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
  | { ok: true; owner: ChatImageOwner; input: SaveChatInput; sessionId?: string }
  | { ok: false; refusal: ForkRefusal };

/** Copies the pages under a reserved ID first, so the new chat appears only once it is complete. */
export async function forkChatSession(
  context: ForkContext,
  source: ForkSource,
  title: string,
): Promise<ForkResult> {
  try {
    const snapshot = await snapshotOf(context, source, title);
    if (!snapshot.ok) return snapshot;
    const chatId = context.repository.reserveChatId();
    const sourceId = snapshot.owner.kind === "chat" ? snapshot.owner.id : undefined;
    const pages = sourceId === undefined ? undefined : context.webPages;
    let cleanFiles: (() => Promise<void>) | undefined;
    let copiedPages = false;
    let enforceQuota: (() => Promise<void>) | undefined;
    try {
      cleanFiles = await context.chatFiles?.copy(snapshot.owner, chatId);
      if (pages && sourceId !== undefined) {
        const copy = await pages.copy(sourceId, chatId, { deferQuota: true });
        copiedPages = copy.created;
        enforceQuota = copy.enforceQuota;
      }
      ensureAttachedFilesStillPresent(context, snapshot);
      await context.repository.commitChatDocument({
        chatId: null,
        chat: {
          ...snapshot.input,
          id: chatId,
          ...(sourceId === undefined
            ? {}
            : {
                forkedFromChatId: sourceId,
                forkedAtTimelineSequence: normalizeSubAgentTimeline({
                  messages: snapshot.input.messages,
                  subAgentDispatches: [],
                  subAgentNotices: [],
                  timelineSequence: snapshot.input.timelineSequence ?? 0,
                }).timelineSequence,
              }),
        },
      });
    } catch (error) {
      await cleanFiles?.().catch((error: unknown) => context.logError(error));
      if (copiedPages) {
        await deleteForkPages(context, chatId);
      }
      return { ok: false, error };
    }
    await enforceQuota?.().catch((error: unknown) => context.logError(error));
    return { ok: true, chatId };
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
  return snapshot(context, { kind: "chat", id: source.chatId }, saveInputOfChat(chat), title);
}

/** Captures the first session bound to the chat, because a later duplicate may hold a stale copy. */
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
    sessionId = context.sessionIdOf(chatId) ?? sessionId;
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
  return snapshot(context, sessionImageOwner(state), context.saveInput(state), title, sessionId);
}

function hasActiveRun(chat: SavedChat | null): boolean {
  return chat?.lastRun !== undefined && isNonTerminalChatSessionStatus(chat.lastRun.status);
}

function snapshot(
  context: ForkContext,
  owner: ChatImageOwner,
  input: SaveChatInput,
  title: string,
  sessionId?: string,
): ForkSnapshot {
  return {
    ok: true,
    owner,
    sessionId,
    input: forkSaveInput(input, { title, at: context.now().toISOString() }),
  };
}

function ensureAttachedFilesStillPresent(
  context: ForkContext,
  snapshot: Extract<ForkSnapshot, { ok: true }>,
): void {
  if (!snapshot.sessionId) return;
  const paths = snapshot.input.attachedContextPaths.filter(isAttachedFilePath);
  if (!paths.length) return;
  const current = context.sessionState(snapshot.sessionId)?.attachedContextPaths;
  if (paths.some((path) => !current?.includes(path))) {
    throw new Error("The attached files changed while the chat was being forked.");
  }
}

async function deleteForkPages(context: ForkContext, chatId: string): Promise<void> {
  try {
    await context.deleteWebPages(chatId);
  } catch (error) {
    context.logError(error);
  }
}
