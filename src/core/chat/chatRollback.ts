import type { ResearchAnswer } from "@core/answer";
import type { ChatDisplayMessage } from "@core/conversation";
import {
  removeSubAgentSessions,
  splitSessionsByParentRuns,
  type SubAgentDispatchEntry,
  type SubAgentNoticeEntry,
  type SubAgentStateSnapshot,
} from "@core/research/subAgent";
import type { ChatAttachment } from "./chatAttachment";
import { lastTurnOf, lastTurnRefusal, type RollbackRefusal } from "./lastTurn";
import type { ConversationSourceRegistry } from "./sourceRegistry";
import { withoutMessageUsages } from "./sourceUsageRemoval";
import { removeOrphanSubAgentAliases } from "./subAgentAliases";

export interface RollbackSource {
  messages: readonly ChatDisplayMessage[];
  sourceRegistry: ConversationSourceRegistry;
  subAgentDispatches: readonly SubAgentDispatchEntry[];
  subAgentNotices: readonly SubAgentNoticeEntry[];
  subAgents: SubAgentStateSnapshot | null;
  researchUpdatedAt: string | null;
}

export interface RollbackCounts {
  messages: number;
  subAgentSessions: number;
}

export interface RolledBackChat {
  messages: ChatDisplayMessage[];
  lastAnswer: ResearchAnswer | null;
  sourceRegistry: ConversationSourceRegistry;
  subAgentDispatches: SubAgentDispatchEntry[];
  subAgentNotices: SubAgentNoticeEntry[];
  subAgents: SubAgentStateSnapshot | null;
  question: string;
  contextPaths: string[];
  attachments: ChatAttachment[];
  startedAt: string;
  counts: RollbackCounts;
}

export type RollbackResult =
  { ok: true; chat: RolledBackChat } | { ok: false; refusal: RollbackRefusal };

export function rollbackLastTurn(source: RollbackSource): RollbackResult {
  const turn = lastTurnOf(source.messages);
  if (turn === null) return { ok: false, refusal: "no-turn" };
  const refusal = lastTurnRefusal(source.messages, source.researchUpdatedAt);
  if (refusal !== null) return { ok: false, refusal };

  const runIds = new Set(turn.runIds);
  const split = source.subAgents && splitSessionsByParentRuns(source.subAgents, runIds);
  if (split && split.continued.length > 0) return { ok: false, refusal: "sub-agent-continued" };

  const messages = source.messages.slice(0, turn.startIndex);
  const lastAnswer = messages.reduce<ResearchAnswer | null>(
    (previous, message) => message.answer ?? previous,
    null,
  );
  const removed = source.messages.slice(turn.startIndex);
  const removedUsageKeys = new Set(removed.map(messageUsageKey).filter((key) => key !== undefined));
  for (const message of messages) {
    const key = messageUsageKey(message);
    if (key !== undefined) removedUsageKeys.delete(key);
  }
  let sourceRegistry = withoutMessageUsages(source.sourceRegistry, removedUsageKeys);
  let subAgents = source.subAgents;
  if (subAgents && split && split.removable.length > 0) {
    const { snapshot, removedImports } = removeSubAgentSessions(
      subAgents,
      new Set(split.removable),
      runIds,
    );
    sourceRegistry = removeOrphanSubAgentAliases(sourceRegistry, {
      ...subAgents,
      imports: removedImports.map((entry) => ({ ...entry, state: "tombstoned" })),
    });
    subAgents = snapshot;
  }

  return {
    ok: true,
    chat: {
      messages,
      lastAnswer,
      sourceRegistry,
      subAgentDispatches: source.subAgentDispatches.filter(
        (entry) => !runIds.has(entry.parentRunId),
      ),
      subAgentNotices: source.subAgentNotices.filter((entry) => !runIds.has(entry.parentRunId)),
      subAgents,
      question: turn.question,
      contextPaths: turn.contextPaths,
      attachments: turn.attachments,
      startedAt: turn.startedAt,
      counts: {
        messages: removed.length,
        subAgentSessions: split?.removable.length ?? 0,
      },
    },
  };
}

function messageUsageKey(message: ChatDisplayMessage): string | undefined {
  return message.id ?? (message.role === "assistant" ? message.createdAt : undefined);
}
