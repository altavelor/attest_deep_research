import { runIdOfAnswerMessage, type ChatDisplayMessage } from "@core/conversation";
import type { ChatAttachment } from "./chatAttachment";

export interface LastTurn {
  startIndex: number;
  question: string;
  contextPaths: string[];
  attachments: ChatAttachment[];
  startedAt: string;
  runIds: string[];
  messageIds: string[];
  touchesResearch: boolean;
}

export type RollbackRefusal =
  | "no-turn"
  | "first-turn"
  | "research-turn"
  | "compacted-turn"
  | "sub-agent-continued"
  | "run-active";

export function lastTurnOf(messages: readonly ChatDisplayMessage[]): LastTurn | null {
  let startIndex = messages.length - 1;
  for (; startIndex >= 0; startIndex -= 1) {
    const message = messages[startIndex];
    if (message.role === "user" && isConversationMessage(message)) break;
  }
  if (startIndex < 0) return null;

  const start = messages[startIndex];
  const turnMessages = messages.slice(startIndex);
  const runIds = new Set<string>();
  const messageIds: string[] = [];
  for (const { id } of turnMessages) {
    if (id === undefined) continue;
    messageIds.push(id);
    const runId = runIdOfAnswerMessage(id);
    if (runId !== null) runIds.add(runId);
  }

  return {
    startIndex,
    question: start.clarificationReply ? "" : start.content,
    contextPaths: [...(start.contextPaths ?? [])],
    attachments: [...(start.attachments ?? [])],
    startedAt: start.createdAt,
    runIds: [...runIds],
    messageIds,
    touchesResearch: turnMessages.some(
      (message) => message.researchTurn === true || message.research !== undefined,
    ),
  };
}

export function lastTurnRefusal(
  messages: readonly ChatDisplayMessage[],
  researchUpdatedAt: string | null,
): RollbackRefusal | null {
  const turn = lastTurnOf(messages);
  if (turn === null) return "no-turn";
  if (!messages.slice(0, turn.startIndex).some(isConversationMessage)) return "first-turn";
  if (
    turn.touchesResearch ||
    (researchUpdatedAt !== null && Date.parse(researchUpdatedAt) >= Date.parse(turn.startedAt))
  ) {
    return "research-turn";
  }
  if (messages.slice(turn.startIndex).some((message) => message.compacted === true)) {
    return "compacted-turn";
  }
  return null;
}

export function lastActionMessageIndex(messages: readonly ChatDisplayMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isConversationMessage(messages[index])) return index;
  }
  return -1;
}

function isConversationMessage(message: ChatDisplayMessage): boolean {
  return message.kind === undefined || message.kind === "message";
}
