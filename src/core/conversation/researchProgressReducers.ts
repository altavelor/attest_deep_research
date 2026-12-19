import { ResearchMode } from "@core/research/researchMode";
import { AssistantResearchProgress, ChainItem, ChatDisplayMessage } from "./model";
import { createMessageId } from "./messageIds";

/**
 * Create the placeholder assistant message for a run. The research mode is
 * recorded on the progress so the transcript can tell an Instant run — which
 * never produces reasoning or tool nodes — from an agentic one.
 */
export function startAssistantProgress(
  messages: ChatDisplayMessage[],
  mode: ResearchMode,
  id: string = createMessageId(),
): ChatDisplayMessage[] {
  const createdAt = new Date().toISOString();
  const assistant: ChatDisplayMessage = {
    id,
    role: "assistant",
    content: "",
    createdAt,
  };
  return [
    ...messages,
    {
      ...assistant,
      researchProgress: { ...researchProgressFromMessage(assistant, createdAt), mode },
    },
  ];
}

export function nextAssistantReasoning(
  messages: ChatDisplayMessage[],
  segmentId: string,
  delta: string,
): ChatDisplayMessage[] {
  const { assistant, existed } = lastAssistant(messages);
  const now = new Date().toISOString();
  const progress = researchProgressFromMessage(assistant, now);
  const segments = [...progress.reasoning.segments];
  const index = segments.findIndex((segment) => segment.id === segmentId);
  if (index >= 0)
    segments[index] = { ...segments[index], content: `${segments[index].content}${delta}` };
  else segments.push({ id: segmentId, kind: "summary", content: delta });
  return replaceLastAssistant(messages, existed, {
    ...assistant,
    researchProgress: {
      ...progress,
      phase: "streaming",
      reasoning: {
        ...progress.reasoning,
        phase: "streaming",
        startedAt: progress.reasoning.startedAt ?? now,
        segments,
      },
    },
  });
}

export function nextAssistantCheckpoint(
  messages: ChatDisplayMessage[],
  checkpointId: string,
  round: number,
  delta: string,
): ChatDisplayMessage[] {
  const { assistant, existed } = lastAssistant(messages);
  const progress = researchProgressFromMessage(assistant, new Date().toISOString());
  const checkpoints = [...progress.checkpoints];
  const index = checkpoints.findIndex((checkpoint) => checkpoint.id === checkpointId);
  if (index >= 0)
    checkpoints[index] = {
      ...checkpoints[index],
      content: `${checkpoints[index].content}${delta}`,
      status: "streaming",
    };
  else
    checkpoints.push({
      id: checkpointId,
      round,
      content: delta,
      status: "streaming",
      bodyOffset: assistant.content.length,
    });
  return replaceLastAssistant(messages, existed, {
    ...assistant,
    content: `${assistant.content}${delta}`,
    researchProgress: { ...progress, phase: "streaming", checkpoints },
  });
}

/**
 * A round the model did not classify as final: its text was shown as the
 * provisional answer body, so it moves into a workflow node and leaves the body
 * for the round that follows. The round is located by the offset recorded when
 * it started streaming, so repeated wording cannot displace the cut.
 */
export function completeAssistantCheckpoint(
  messages: ChatDisplayMessage[],
  checkpointId: string,
): ChatDisplayMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !last.researchProgress) return messages;
  const checkpoint = last.researchProgress.checkpoints.find((item) => item.id === checkpointId);
  if (!checkpoint) return messages;
  const shownAt = checkpoint.bodyOffset ?? -1;
  const shownLength = checkpoint.content.length;
  const demoted =
    shownLength > 0 &&
    shownAt >= 0 &&
    last.content.slice(shownAt, shownAt + shownLength) === checkpoint.content;
  const shiftOffset = (offset: number | undefined): number | undefined =>
    offset !== undefined && offset > shownAt ? offset - shownLength : offset;
  return [
    ...messages.slice(0, -1),
    {
      ...last,
      content: demoted
        ? last.content.slice(0, shownAt) + last.content.slice(shownAt + shownLength)
        : last.content,
      researchProgress: {
        ...last.researchProgress,
        checkpoints: last.researchProgress.checkpoints.map((item) => {
          if (item.id === checkpointId) return { ...item, status: "complete" };
          return demoted ? { ...item, bodyOffset: shiftOffset(item.bodyOffset) } : item;
        }),
        chain: demoted
          ? [
              ...last.researchProgress.chain,
              {
                kind: "checkpoint",
                id: checkpoint.id,
                round: checkpoint.round,
                content: checkpoint.content,
                status: "complete",
              },
            ]
          : last.researchProgress.chain,
      },
    },
  ];
}
export function promoteAssistantCheckpoint(
  messages: ChatDisplayMessage[],
  checkpointId: string,
): ChatDisplayMessage[] {
  return updateCheckpoints(messages, (checkpoint) =>
    checkpoint.id === checkpointId ? { ...checkpoint, status: "finalizing" } : checkpoint,
  );
}

export function finalizeLastAssistantReasoning(
  messages: ChatDisplayMessage[],
): ChatDisplayMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !last.researchProgress) return messages;
  const completedAt = new Date().toISOString();
  const startedAt = last.researchProgress.reasoning.startedAt;
  return [
    ...messages.slice(0, -1),
    {
      ...last,
      researchProgress: {
        ...last.researchProgress,
        phase: "complete",
        reasoning: {
          ...last.researchProgress.reasoning,
          phase: "complete",
          completedAt,
          ...(startedAt
            ? { durationMs: Math.max(0, Date.parse(completedAt) - Date.parse(startedAt)) }
            : {}),
        },
        checkpoints: last.researchProgress.checkpoints.map((checkpoint) =>
          checkpoint.status === "streaming" ? { ...checkpoint, status: "interrupted" } : checkpoint,
        ),
      },
    },
  ];
}

export function interruptLastAssistantProgress(
  messages: ChatDisplayMessage[],
  nowMs?: number,
): ChatDisplayMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !last.researchProgress) return messages;
  const reasoning = last.researchProgress.reasoning;
  const completion =
    nowMs !== undefined && reasoning?.completedAt === undefined
      ? interruptedReasoningTiming(reasoning?.startedAt, nowMs)
      : {};
  const finalizingContent = last.researchProgress.checkpoints.reduce<string | undefined>(
    (content, checkpoint) => (checkpoint.status === "finalizing" ? checkpoint.content : content),
    undefined,
  );
  return [
    ...messages.slice(0, -1),
    {
      ...last,
      content: last.content || finalizingContent || "",
      researchProgress: {
        ...last.researchProgress,
        phase: "interrupted",
        reasoning: {
          ...reasoning,
          ...completion,
          phase: "interrupted",
          segments: reasoning?.segments ?? [],
        },
        checkpoints: last.researchProgress.checkpoints.map((checkpoint) =>
          checkpoint.status === "streaming" || checkpoint.status === "finalizing"
            ? { ...checkpoint, status: "interrupted" }
            : checkpoint,
        ),
      },
    },
  ];
}

function interruptedReasoningTiming(
  startedAt: unknown,
  nowMs: number,
): { completedAt: string; durationMs?: number } {
  const completedAt = new Date(nowMs).toISOString();
  if (typeof startedAt !== "string") return { completedAt };
  const startedAtMs = Date.parse(startedAt);
  return Number.isFinite(startedAtMs)
    ? { completedAt, durationMs: Math.max(0, nowMs - startedAtMs) }
    : { completedAt };
}

export function nextChainToolCallStart(
  messages: ChatDisplayMessage[],
  id: string,
  name: string,
  label: string,
  args?: Record<string, unknown>,
  parentId?: string,
  fetchTargets?: string[],
  searchSources?: string[],
  nowMs?: number,
): ChatDisplayMessage[] {
  const { assistant, existed } = lastAssistant(messages);
  const progress = researchProgressFromMessage(assistant, new Date().toISOString());
  const item: ChainItem = {
    kind: "tool-call",
    id,
    name,
    label,
    status: "pending",
    args,
    ...(nowMs !== undefined ? { startedAtMs: nowMs } : {}),
    ...(fetchTargets?.length ? { fetchTargets } : {}),
    ...(searchSources?.length ? { searchSources } : {}),
  };
  const chain = parentId ? appendChild(progress.chain, parentId, item) : [...progress.chain, item];
  return replaceLastAssistant(messages, existed, {
    ...assistant,
    researchProgress: { ...progress, chain },
  });
}

export function nextChainToolCallEnd(
  messages: ChatDisplayMessage[],
  id: string,
  ok: boolean,
  resolvedLabel?: string,
  resultSummary?: string,
  resultJson?: string,
  parentId?: string,
  nowMs?: number,
): ChatDisplayMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !last.researchProgress) return messages;
  const apply = (item: Extract<ChainItem, { kind: "tool-call" }>): ChainItem => ({
    ...item,
    status: ok ? "complete" : "failed",
    ...(nowMs !== undefined && item.startedAtMs !== undefined
      ? { durationMs: Math.max(0, nowMs - item.startedAtMs) }
      : {}),
    ...(resolvedLabel !== undefined ? { label: resolvedLabel } : {}),
    ...(resultSummary !== undefined ? { resultSummary } : {}),
    ...(resultJson !== undefined ? { resultJson } : {}),
  });
  const chain = parentId
    ? updateChild(last.researchProgress.chain, parentId, id, apply)
    : last.researchProgress.chain.map((item) =>
        item.kind === "tool-call" && item.id === id ? apply(item) : item,
      );
  return [
    ...messages.slice(0, -1),
    { ...last, researchProgress: { ...last.researchProgress, chain } },
  ];
}

export function nextChainSubAgentPhase(
  messages: ChatDisplayMessage[],
  parentId: string,
  phase: string,
): ChatDisplayMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !last.researchProgress) return messages;
  const chain = last.researchProgress.chain.map((item) =>
    item.kind === "tool-call" && item.id === parentId ? { ...item, phase } : item,
  );
  return [
    ...messages.slice(0, -1),
    { ...last, researchProgress: { ...last.researchProgress, chain } },
  ];
}
export function nextChainReasoningSegment(
  messages: ChatDisplayMessage[],
  segmentId: string,
  delta: string,
): ChatDisplayMessage[] {
  const { assistant, existed } = lastAssistant(messages);
  const progress = researchProgressFromMessage(assistant, new Date().toISOString());
  const chain = [...progress.chain];
  const index = chain.findIndex(
    (item) => item.kind === "reasoning" && item.segmentId === segmentId,
  );
  if (index >= 0) {
    const item = chain[index] as Extract<ChainItem, { kind: "reasoning" }>;
    chain[index] = { ...item, content: item.content + delta };
  } else chain.push({ kind: "reasoning", segmentId, content: delta });
  return replaceLastAssistant(messages, existed, {
    ...assistant,
    researchProgress: { ...progress, chain },
  });
}

function lastAssistant(messages: ChatDisplayMessage[]): {
  assistant: ChatDisplayMessage;
  existed: boolean;
} {
  const last = messages.at(-1);
  return last?.role === "assistant"
    ? { assistant: last, existed: true }
    : {
        assistant: {
          id: createMessageId(),
          role: "assistant",
          content: "",
          createdAt: new Date().toISOString(),
        },
        existed: false,
      };
}
function replaceLastAssistant(
  messages: ChatDisplayMessage[],
  existed: boolean,
  assistant: ChatDisplayMessage,
): ChatDisplayMessage[] {
  return existed ? [...messages.slice(0, -1), assistant] : [...messages, assistant];
}
function updateCheckpoints(
  messages: ChatDisplayMessage[],
  apply: (
    checkpoint: AssistantResearchProgress["checkpoints"][number],
  ) => AssistantResearchProgress["checkpoints"][number],
): ChatDisplayMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !last.researchProgress) return messages;
  return [
    ...messages.slice(0, -1),
    {
      ...last,
      researchProgress: {
        ...last.researchProgress,
        checkpoints: last.researchProgress.checkpoints.map(apply),
      },
    },
  ];
}
function appendChild(chain: ChainItem[], parentId: string, child: ChainItem): ChainItem[] {
  return chain.map((item) =>
    item.kind === "tool-call" && item.id === parentId
      ? { ...item, children: [...(item.children ?? []), child] }
      : item,
  );
}
function updateChild(
  chain: ChainItem[],
  parentId: string,
  childId: string,
  apply: (item: Extract<ChainItem, { kind: "tool-call" }>) => ChainItem,
): ChainItem[] {
  return chain.map((item) =>
    item.kind !== "tool-call" || item.id !== parentId
      ? item
      : {
          ...item,
          children: (item.children ?? []).map((child) =>
            child.kind === "tool-call" && child.id === childId ? apply(child) : child,
          ),
        },
  );
}
function researchProgressFromMessage(
  message: ChatDisplayMessage,
  now: string,
): AssistantResearchProgress {
  return (
    message.researchProgress ?? {
      phase: "streaming",
      disclosure: "auto",
      view: "expanded",
      reasoning: { phase: "streaming", startedAt: now, segments: [] },
      checkpoints: [],
      chain: [],
    }
  );
}
