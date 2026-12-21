import {
  ChatStorageError,
  type ChatDocumentChange,
  type ChatFileBaseline,
  type ChatRepository,
  type SavedChat,
} from "@application/ports/chat";
import type { ChatWebPages, ChatWebPagesStore } from "@application/ports";
import { citedChatWebEvidenceIds } from "@application/sources";
import { saveInputOfChat } from "@core/chat/chatFork";
import {
  rollbackLastTurn as rollbackTurn,
  type RollbackCounts,
  type RollbackResult,
  type RolledBackChat,
} from "@core/chat/chatRollback";
import type { SavedChatRunState } from "@core/chat/chatSession";
import type { ChatWebPageRecord } from "@core/chat/chatWebPage";
import type { RollbackRefusal } from "@core/chat/lastTurn";
import type { SavedChatDeepResearch } from "@core/chat/savedChat";
import type { SubAgentStateSnapshot } from "@core/research/subAgent";
import { runIdOfAnswerMessage } from "@core/conversation";
import type { RewriteOutcome, SessionAfter, SessionRewrite } from "./chatSessionRewrite";
import type { ChatSessionState } from "./chatSessionTypes";

export interface RollbackPreview {
  counts: RollbackCounts & { webPages: number };
  question: string;
}

export type RollbackOutcome =
  | { ok: true; preview: RollbackPreview }
  | { ok: false; refusal: RollbackRefusal }
  | { ok: false; error: unknown };

export interface RollbackContext {
  repository: ChatRepository;
  webPages?: ChatWebPagesStore;
  sessionState(sessionId: string): ChatSessionState | undefined;
  isBusy(sessionId: string): boolean;
  rewrite(
    sessionId: string,
    rewrite: SessionRewrite,
    after?: SessionAfter,
  ): Promise<RewriteOutcome>;
  setDraft(sessionId: string, draft: string): void;
  logError(error: unknown): void;
}

export function webPagesToPrune(
  pages: readonly ChatWebPageRecord[],
  startedAt: string,
  cited: ReadonlySet<string>,
): string[] {
  const cutoff = Date.parse(startedAt);
  return pages
    .filter((page) => Date.parse(page.fetchedAt) >= cutoff && !cited.has(page.evidenceId))
    .map((page) => page.evidenceId);
}

export async function previewRollback(
  context: RollbackContext,
  sessionId: string,
): Promise<RollbackOutcome> {
  const state = context.sessionState(sessionId);
  if (!state) return missingChat();
  if (context.isBusy(sessionId)) return { ok: false, refusal: "run-active" };

  try {
    const stored = state.chatId === null ? null : await context.repository.loadChat(state.chatId);
    const result = rollbackTurn({
      ...state,
      subAgents: readableSubAgents(stored),
      researchUpdatedAt: researchUpdatedAt(state.deepResearch),
    });
    if (!result.ok) return result;
    const pages = state.chatId === null ? undefined : context.webPages?.open(state.chatId);
    return rollbackPreview(result.chat, (await prunablePages(pages, result.chat)).length);
  } catch (error) {
    return { ok: false, error };
  }
}

export async function rollbackLastTurnOf(
  context: RollbackContext,
  sessionId: string,
): Promise<RollbackOutcome> {
  let turn: RollbackResult | undefined;
  let removedPages = 0;
  const outcome = await context.rewrite(
    sessionId,
    ({ chat, base }) => {
      const subAgents = readableSubAgents(chat);
      const result = rollbackTurn({
        ...chat,
        subAgentDispatches: chat.subAgentDispatches ?? [],
        subAgentNotices: chat.subAgentNotices ?? [],
        subAgents,
        researchUpdatedAt: researchUpdatedAt(chat.deepResearch),
      });
      turn = result;
      if (!result.ok) return null;
      return rollbackChange(chat, base, result.chat, subAgents);
    },
    async (committed) => {
      if (!turn?.ok) return;
      const { question, startedAt } = turn.chat;
      const draft = context.sessionState(sessionId)?.draft ?? "";
      if (question) context.setDraft(sessionId, draft ? `${question}\n\n${draft}` : question);
      removedPages = await prunePages(context, committed, startedAt);
    },
  );

  if (!outcome.ok) {
    if ("error" in outcome) return outcome;
    if (outcome.refusal === "missing") return missingChat();
    return { ok: false, refusal: outcome.refusal === "unsaved" ? "no-turn" : "run-active" };
  }
  if (!turn) return { ok: false, error: new Error("The rollback did not load the saved chat.") };
  return turn.ok ? rollbackPreview(turn.chat, removedPages) : turn;
}

function readableSubAgents(chat: SavedChat | null) {
  if (chat?.recoveredFrom === "previous" || chat?.subAgents?.status === "unreadable") {
    throw new ChatStorageError(
      "unreadable-section",
      "The saved chat could not be read in full and was left unchanged.",
    );
  }
  return chat?.subAgents?.snapshot ?? null;
}

function researchUpdatedAt(research: SavedChatDeepResearch | undefined): string | null {
  return research?.status === "ready" ? (research.section.active?.updatedAt ?? null) : null;
}

function rollbackChange(
  chat: SavedChat,
  base: ChatFileBaseline,
  turn: RolledBackChat,
  previousSubAgents: SubAgentStateSnapshot | null,
): ChatDocumentChange {
  const lastRun = completedRun(turn, chat.lastRun);
  return {
    chatId: chat.id,
    base,
    requireCompleteBaseline: true,
    chat: {
      ...saveInputOfChat(chat),
      messages: turn.messages,
      lastAnswer: turn.lastAnswer,
      sourceRegistry: turn.sourceRegistry,
      subAgentDispatches: turn.subAgentDispatches,
      subAgentNotices: turn.subAgentNotices,
      attachedContextPaths: [...new Set([...chat.attachedContextPaths, ...turn.contextPaths])],
      unreadCompletion: false,
      ...(lastRun ? { lastRun } : {}),
    },
    ...(turn.subAgents && turn.subAgents !== previousSubAgents
      ? { subAgents: turn.subAgents }
      : {}),
  };
}

function completedRun(
  turn: RolledBackChat,
  previous: SavedChatRunState | undefined,
): SavedChatRunState | undefined {
  const at = turn.messages.at(-1)?.createdAt;
  const runId =
    turn.messages
      .map((message) => runIdOfAnswerMessage(message.id))
      .filter((id) => id !== null)
      .at(-1) ?? previous?.runId;
  if (runId === undefined || at === undefined) return undefined;
  return { runId, startedAt: at, completedAt: at, status: "completed" };
}

function missingChat(): { ok: false; error: ChatStorageError } {
  return { ok: false, error: new ChatStorageError("chat-missing", "The chat could not be found.") };
}

function rollbackPreview(turn: RolledBackChat, webPages: number): RollbackOutcome {
  return { ok: true, preview: { question: turn.question, counts: { ...turn.counts, webPages } } };
}

async function prunablePages(
  pages: ChatWebPages | undefined,
  chat: Pick<RolledBackChat, "sourceRegistry" | "startedAt">,
): Promise<string[]> {
  if (!pages) return [];
  const cited = new Set(citedChatWebEvidenceIds(chat.sourceRegistry));
  return webPagesToPrune(await pages.list(), chat.startedAt, cited);
}

async function prunePages(
  context: RollbackContext,
  chat: SavedChat,
  startedAt: string,
): Promise<number> {
  let removed = 0;
  try {
    const pages = context.webPages?.open(chat.id);
    if (!pages) return removed;
    for (const id of await prunablePages(pages, {
      sourceRegistry: chat.sourceRegistry,
      startedAt,
    })) {
      try {
        await pages.remove(id);
        removed += 1;
      } catch (error) {
        context.logError(error);
      }
    }
  } catch (error) {
    context.logError(error);
  }
  return removed;
}
