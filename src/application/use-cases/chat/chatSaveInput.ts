import type { ResearchAnswer } from "@core/answer";
import { inferChatTitle, type SaveChatInput, type SavedChat } from "@core/chat/savedChat";
import { normalizeSubAgentTimeline } from "@core/chat/subAgentTimeline";
import { stripChainDisplayFields, stripMessageDiagnostics } from "@core/conversation";
import type { ChatDiagnosticJournal } from "@core/diagnosticsJournal";
import { isRecord } from "@shared";
import { adoptedSettingsOf, sessionStateFromSavedChat } from "./chatSessionSnapshots";
import type { ChatSessionState } from "./chatSessionTypes";

/**
 * Builds the persisted form of a live session: one normalized parent timeline, no
 * display-only chain fields, and diagnostics and a non-empty journal only when the user keeps them.
 */
export function chatSaveInput(state: ChatSessionState, persistDiagnostics: boolean): SaveChatInput {
  const timeline = normalizeSubAgentTimeline(state);
  const displayFree = stripChainDisplayFields(timeline.messages);
  return {
    id: state.chatId ?? undefined,
    ...(state.forkedAtTimelineSequence
      ? { forkedAtTimelineSequence: state.forkedAtTimelineSequence }
      : {}),
    ...(state.chatId === null ? { title: inferChatTitle(state.messages) } : {}),
    messages: persistDiagnostics ? displayFree : stripMessageDiagnostics(displayFree),
    lastAnswer: persistDiagnostics
      ? state.lastAnswer
      : stripAnswerContextDiagnostics(state.lastAnswer),
    attachedContextPaths: state.attachedContextPaths,
    chatSettings: state.chatSettings,
    sourceRegistry: state.sourceRegistry,
    subAgentDispatches: [...timeline.subAgentDispatches],
    subAgentNotices: [...timeline.subAgentNotices],
    timelineSequence: timeline.timelineSequence,
    ...(persistDiagnostics && hasJournalContent(state.diagnosticJournal)
      ? { diagnosticJournal: state.diagnosticJournal }
      : {}),
    ...(state.deepResearch?.status === "ready"
      ? { researchSection: state.deepResearch.section }
      : {}),
  };
}

export function sessionContentMatchesSavedChat(
  state: ChatSessionState,
  chat: SavedChat,
  persistDiagnostics: boolean,
): boolean {
  const savedState = sessionStateFromSavedChat(state.sessionId, chat, chat.chatSettings);
  const { diagnosticJournal: _liveJournal, ...live } = chatSaveInput(state, persistDiagnostics);
  const { diagnosticJournal: _storedJournal, ...stored } = chatSaveInput(
    savedState,
    persistDiagnostics,
  );
  const adopted = adoptedSettingsOf(state);
  if (
    adopted &&
    contentText(adopted.stored) === contentText(stored.chatSettings) &&
    contentText(adopted.resolved) === contentText(live.chatSettings)
  ) {
    live.chatSettings = stored.chatSettings;
  }
  return contentText(live) === contentText(stored);
}

export function contentText(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    isRecord(entry)
      ? Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((key) => [key, entry[key]]),
        )
      : entry,
  );
}

function hasJournalContent(journal: ChatDiagnosticJournal): boolean {
  return journal.entries.length > 0 || journal.omitted > 0;
}

function stripAnswerContextDiagnostics(answer: ResearchAnswer | null): ResearchAnswer | null {
  if (!answer?.contextDiagnostics) return answer;
  const { contextDiagnostics: _contextDiagnostics, ...rest } = answer;
  return rest;
}
