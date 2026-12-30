import { createConversationSourceRegistry } from "@core/chat/sourceRegistry";
import type { SavedChat, SavedChatSettings } from "@core/chat/savedChat";
import { normalizeSubAgentTimeline } from "@core/chat/subAgentTimeline";
import { emptyJournal } from "@core/diagnosticsJournal";
import { parseSubAgentDirective } from "@core/research";
import type { ResearchMode } from "@core/research";
import type { ChatRunRequest, ChatSessionState } from "./chatSessionTypes";

interface AdoptedChatSettings {
  stored: SavedChatSettings;
  resolved: SavedChatSettings;
}

const adoptedChatSettings = new WeakMap<ChatSessionState, AdoptedChatSettings>();

export function adoptedSettingsOf(state: ChatSessionState): AdoptedChatSettings | undefined {
  return adoptedChatSettings.get(state);
}

export function createIdleSessionState(
  sessionId: string,
  chatSettings: SavedChatSettings,
): ChatSessionState {
  return {
    sessionId,
    chatId: null,
    status: "idle",
    activeRunId: null,
    messages: [],
    lastAnswer: null,
    sourceRegistry: createConversationSourceRegistry(),
    attachedContextPaths: [],
    chatSettings,
    draft: "",
    progressLabel: null,
    researchActivity: null,
    runMetrics: null,
    round: null,
    startedAt: null,
    completedAt: null,
    unreadCompletion: false,
    interruptionReason: null,
    subAgentDispatches: [],
    subAgentNotices: [],
    timelineSequence: 0,
    recoveredFromPrevious: false,
    diagnosticJournal: emptyJournal(),
  };
}

/** Builds the runtime session that represents an already persisted chat. */
export function sessionStateFromSavedChat(
  sessionId: string,
  chat: SavedChat,
  chatSettings: SavedChatSettings,
): ChatSessionState {
  const lastRun = chat.lastRun;
  const timeline = normalizeSubAgentTimeline({
    messages: chat.messages,
    subAgentDispatches: chat.subAgentDispatches ?? [],
    subAgentNotices: chat.subAgentNotices ?? [],
    timelineSequence: chat.timelineSequence ?? 0,
  });
  const state: ChatSessionState = {
    ...createIdleSessionState(sessionId, chatSettings),
    chatId: chat.id,
    ...(chat.forkedFromChatId
      ? {
          forkedFromChatId: chat.forkedFromChatId,
          forkedAtTimelineSequence: chat.forkedAtTimelineSequence ?? timeline.timelineSequence,
        }
      : {}),
    status: terminalStatusOf(chat),
    messages: timeline.messages,
    subAgentDispatches: timeline.subAgentDispatches,
    subAgentNotices: timeline.subAgentNotices,
    timelineSequence: timeline.timelineSequence,
    lastAnswer: chat.lastAnswer,
    sourceRegistry: chat.sourceRegistry,
    attachedContextPaths: [...chat.attachedContextPaths],
    startedAt: lastRun?.startedAt ?? null,
    completedAt: lastRun?.completedAt ?? null,
    unreadCompletion: chat.unreadCompletion,
    interruptionReason: lastRun?.status === "interrupted" ? lastRun.interruptionReason : null,
    recoveredFromPrevious: chat.recoveredFrom === "previous",
    diagnosticJournal: chat.diagnosticJournal ?? emptyJournal(),
    ...(chat.deepResearch ? { deepResearch: chat.deepResearch } : {}),
  };
  adoptedChatSettings.set(state, {
    stored: structuredClone(chat.chatSettings),
    resolved: structuredClone(chatSettings),
  });
  return state;
}

/**
 * A persisted chat is never adopted as a live run: startup recovery has already
 * normalized stale non-terminal runs, so anything still non-terminal here is
 * shown as interrupted rather than as a run nobody drives.
 */
function terminalStatusOf(chat: SavedChat): ChatSessionState["status"] {
  const status = chat.lastRun?.status;
  if (status === undefined) return "idle";
  if (status === "completed" || status === "failed" || status === "interrupted") return status;
  return "interrupted";
}

/** Resolves the mode and question once, treating structured research labels as literal text. */
export function resolveRunInput(
  request: Pick<ChatRunRequest, "question" | "research" | "thinking">,
  researchMode: ResearchMode | undefined,
): { question: string; mode: ResearchMode; forceSubAgent: boolean } {
  if (request.research) {
    return { question: request.question, mode: "deep-research", forceSubAgent: false };
  }
  const { cleanedQuestion, forceSubAgent } = parseSubAgentDirective(request.question);
  return {
    question: cleanedQuestion || request.question,
    forceSubAgent,
    mode: forceSubAgent || request.thinking ? "thinking" : (researchMode ?? "instant"),
  };
}
