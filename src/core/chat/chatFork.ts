import type { SaveChatInput, SavedChat } from "./savedChat";

export function saveInputOfChat(chat: SavedChat): SaveChatInput {
  return {
    id: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    messages: chat.messages,
    lastAnswer: chat.lastAnswer,
    attachedContextPaths: chat.attachedContextPaths,
    chatSettings: chat.chatSettings,
    sourceRegistry: chat.sourceRegistry,
    subAgentDispatches: chat.subAgentDispatches ?? [],
    subAgentNotices: chat.subAgentNotices ?? [],
    timelineSequence: chat.timelineSequence ?? 0,
    ...(chat.diagnosticJournal ? { diagnosticJournal: chat.diagnosticJournal } : {}),
    ...(chat.deepResearch?.status === "ready"
      ? { researchSection: chat.deepResearch.section }
      : {}),
  };
}

export function forkSaveInput(
  source: SaveChatInput,
  options: { title: string; at: string },
): SaveChatInput {
  const { id: _id, lastRun: _lastRun, ...content } = source;
  return {
    ...structuredClone(content),
    subAgentDispatches: [],
    subAgentNotices: [],
    title: options.title,
    createdAt: options.at,
    updatedAt: options.at,
    unreadCompletion: false,
  };
}
