import { ChatMessage, ChatRequest, ModelToolOutput } from "@core/agent";
import { MAX_PROMPT_SYSTEM_CHARS } from "@core/diagnosticsPromptTypes";
import { PromptDeltaMessageDiagnostic, RoundPromptDeltaDiagnostic } from "@core/diagnostics";

const MESSAGE_CONTENT_CAP = 6_000;

/**
 * Builds the incremental prompt-delta record for one thinking round: the messages
 * appended to the transcript since the previous round's request (round 1 sees the
 * full initial prompt) plus, in provider-continuation mode, the tool outputs that
 * travel outside `messages`.
 */
export function buildRoundPromptDelta(
  round: number,
  toolChoice: ChatRequest["toolChoice"],
  appendedMessages: ChatMessage[],
  toolOutputs?: ModelToolOutput[],
  serviceMessages: ReadonlySet<ChatMessage> = new Set(),
): RoundPromptDeltaDiagnostic {
  const messages = appendedMessages.map((message) =>
    serviceMessages.has(message)
      ? { role: message.role, chars: (message.content ?? "").length, ...imageCount(message) }
      : promptDeltaMessage(message),
  );
  for (const output of toolOutputs ?? []) {
    messages.push({ role: "tool", chars: output.output.length, toolCallId: output.callId });
  }
  return {
    round,
    toolChoice: JSON.stringify(toolChoice ?? null),
    ...(toolOutputs ? { viaContinuation: true } : {}),
    messages,
  };
}

function promptDeltaMessage(message: ChatMessage): PromptDeltaMessageDiagnostic {
  const content = message.content ?? "";
  const base: PromptDeltaMessageDiagnostic = {
    role: message.role,
    chars: content.length,
    ...imageCount(message),
  };
  if (message.role === "tool") {
    return { ...base, ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}) };
  }
  if (message.toolCalls && message.toolCalls.length > 0) {
    base.toolCallNames = message.toolCalls.map((call) => call.name);
  }
  const cap = message.role === "system" ? MAX_PROMPT_SYSTEM_CHARS : MESSAGE_CONTENT_CAP;
  base.content = content.slice(0, cap);
  if (content.length > cap) {
    base.truncatedChars = content.length - cap;
  }
  return base;
}

function imageCount(message: ChatMessage): { images?: number } {
  return message.images && message.images.length > 0 ? { images: message.images.length } : {};
}
